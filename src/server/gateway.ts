import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import {
  DEFAULT_GATEWAY_HOST,
  DEFAULT_GATEWAY_PORT,
  GRACE_PERIOD_MS,
  IDLE_DATA_SOCKET_MS,
  KEEPALIVE_MS,
  MAX_ACTIVE_REQUESTS_PER_TUNNEL,
  MAX_IDLE_SOCKETS_PER_TUNNEL,
  MAX_REGISTER_BODY_BYTES,
  MAX_TUNNELS_PER_TOKEN,
  PROTOCOL_VERSION,
  RANDOM_NAME_ATTEMPTS,
  RATE_LIMIT_PER_MINUTE,
  SOCKET_WAIT_MS,
  UPGRADE_PROTOCOL,
  UPSTREAM_IDLE_MS,
} from '../shared/constants.ts'
import { randomName, validateName } from '../shared/names.ts'
import {
  HEADER_TUNNEL_ID,
  HEADER_VERSION,
  PATH_CADDY_ASK,
  PATH_CONNECT,
  PATH_HEALTH,
  PATH_TUNNELS,
  parseRegisterRequest,
  type RegisterResponse,
} from '../shared/protocol.ts'
import { err, ok, type Result } from '../shared/result.ts'
import { bearerToken, TokenSet } from './auth.ts'
import { forwardHttp, forwardUpgrade, type ForwardContext } from './forward.ts'
import { classifyHost, isLoopback, isOriginForm, pathOf } from './hosts.ts'
import { timestamp } from './log.ts'
import { RateLimiter } from './ratelimit.ts'
import { Registry, TunnelError } from './registry.ts'
import { parseJson, readBody, rejectSocket, sendJson, sendText } from './respond.ts'

export interface GatewayOptions {
  /** Public base URL, for example "https://tunnel.example.com". A port of 0 is replaced by the bound port. */
  publicUrl: string | URL
  /** Client tokens allowed to create tunnels. */
  tokens: readonly string[]
  port?: number
  host?: string
  maxTunnelsPerToken?: number
  maxIdleSockets?: number
  maxActiveRequests?: number
  rateLimitPerMinute?: number
  gracePeriodMs?: number
  socketWaitMs?: number
  upstreamIdleMs?: number
  log?: (line: string) => void
}

export interface Gateway {
  readonly server: Server
  readonly publicUrl: URL
  /** Start listening. Resolves with the public URL. */
  listen(): Promise<URL>
  close(): Promise<void>
}

/** A request straight from this machine (Caddy's on-demand TLS check), not proxied from a visitor. */
function isDirectLoopback(req: IncomingMessage): boolean {
  return isLoopback(req.socket.remoteAddress) && req.headers['x-forwarded-for'] === undefined
}

export function createGateway(options: GatewayOptions): Gateway {
  const publicUrl = new URL(options.publicUrl)
  const apex = publicUrl.hostname.toLowerCase()
  const log = options.log ?? ((line: string) => console.log(line))
  const tokens = new TokenSet(options.tokens)
  const maxIdleSockets = options.maxIdleSockets ?? MAX_IDLE_SOCKETS_PER_TUNNEL
  const registry = new Registry({
    maxTunnelsPerOwner: options.maxTunnelsPerToken ?? MAX_TUNNELS_PER_TOKEN,
    maxIdleSockets,
    maxActive: options.maxActiveRequests ?? MAX_ACTIVE_REQUESTS_PER_TUNNEL,
    gracePeriodMs: options.gracePeriodMs ?? GRACE_PERIOD_MS,
    onRemove: tunnel => log(`${timestamp()} tunnel ${tunnel.name} closed`),
  })
  const ctx: ForwardContext = {
    registry,
    limiter: new RateLimiter(options.rateLimitPerMinute ?? RATE_LIMIT_PER_MINUTE),
    proto: publicUrl.protocol === 'https:' ? 'https' : 'http',
    socketWaitMs: options.socketWaitMs ?? SOCKET_WAIT_MS,
    upstreamIdleMs: options.upstreamIdleMs ?? UPSTREAM_IDLE_MS,
    log,
  }
  const tunnelUrl = (name: string): string => `${publicUrl.protocol}//${name}.${publicUrl.host}`

  function chooseName(requested: string | undefined): Result<string, TunnelError> {
    if (requested !== undefined) {
      const valid = validateName(requested)
      return valid.ok ? valid : err(new TunnelError(400, valid.error))
    }
    for (let attempt = 0; attempt < RANDOM_NAME_ATTEMPTS; attempt++) {
      const name = randomName()
      if (!registry.has(name)) return ok(name)
    }
    return err(new TunnelError(503, 'Could not pick a free random name. Pass --name.'))
  }

  async function register(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const owner = tokens.match(bearerToken(req))
    if (!owner) return sendJson(res, 401, { error: 'Invalid or missing token. Check OPEN_TUNNEL_TOKEN.' })
    const body = await readBody(req, MAX_REGISTER_BODY_BYTES)
    if (!body.ok) return sendJson(res, 413, { error: 'Request body too large.' })
    const parsed = parseRegisterRequest(parseJson(body.value))
    if (!parsed.ok) return sendJson(res, 400, { error: parsed.error })
    const name = chooseName(parsed.value.name)
    if (!name.ok) return sendJson(res, name.error.status, { error: name.error.message })
    const created = registry.create({ name: name.value, owner, port: parsed.value.port, hostHeader: parsed.value.hostHeader })
    if (!created.ok) return sendJson(res, created.error.status, { error: created.error.message })
    const tunnel = created.value
    log(`${timestamp()} tunnel ${tunnel.name} opened -> localhost:${tunnel.port}`)
    const response: RegisterResponse = {
      id: tunnel.id,
      name: tunnel.name,
      url: tunnelUrl(tunnel.name),
      secret: tunnel.secret,
      maxSockets: maxIdleSockets,
    }
    sendJson(res, 201, response)
  }

  function unregister(req: IncomingMessage, res: ServerResponse, id: string): void {
    const tunnel = registry.getById(id)
    if (!tunnel || !registry.authorize(tunnel, bearerToken(req))) return sendJson(res, 404, { error: 'Tunnel not found.' })
    registry.remove(tunnel)
    res.writeHead(204).end()
  }

  function caddyAsk(req: IncomingMessage, res: ServerResponse): void {
    const domain = new URL(req.url ?? '/', 'http://gateway').searchParams.get('domain')
    const route = classifyHost(domain, apex)
    const known = route.kind === 'apex' || (route.kind === 'tunnel' && registry.has(route.name))
    sendText(res, known ? 200 : 404, known ? 'ok' : 'unknown domain')
  }

  async function apiRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = pathOf(req.url)
    if (path === PATH_TUNNELS) {
      if (req.method === 'POST') return register(req, res)
      return sendJson(res, 405, { error: 'Use POST.' })
    }
    if (path.startsWith(PATH_TUNNELS + '/')) {
      if (req.method === 'DELETE') return unregister(req, res, path.slice(PATH_TUNNELS.length + 1))
      return sendJson(res, 405, { error: 'Use DELETE.' })
    }
    if (path === '/' && req.method === 'GET') return sendText(res, 200, 'open-tunnel gateway')
    sendJson(res, 404, { error: 'Not found.' })
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isOriginForm(req.url)) return sendText(res, 400, 'Bad request target.')
    const route = classifyHost(req.headers.host, apex)
    if (route.kind === 'tunnel') return forwardHttp(ctx, route.name, req, res)
    const path = pathOf(req.url)
    if (path === PATH_CADDY_ASK && isDirectLoopback(req)) return caddyAsk(req, res)
    if (path === PATH_HEALTH && (route.kind === 'apex' || isDirectLoopback(req))) return sendText(res, 200, 'ok')
    if (route.kind === 'apex') return apiRequest(req, res)
    sendText(res, 404, 'Unknown host.')
  }

  function acceptDataSocket(req: IncomingMessage, socket: Socket, head: Buffer): void {
    if (req.headers[HEADER_VERSION] !== PROTOCOL_VERSION) {
      return rejectSocket(socket, 400, 'Unsupported open-tunnel protocol version. Use the same open-tunnel version for the client and the gateway.')
    }
    const id = req.headers[HEADER_TUNNEL_ID]
    const tunnel = typeof id === 'string' ? registry.getById(id) : undefined
    if (!tunnel) return rejectSocket(socket, 404, 'Tunnel not found.')
    if (!registry.authorize(tunnel, bearerToken(req))) return rejectSocket(socket, 401, 'Invalid tunnel secret.')
    if (head.length > 0) return rejectSocket(socket, 400, 'Unexpected data before the upgrade completed.')
    if (!registry.canAcceptSocket(tunnel)) return rejectSocket(socket, 429, 'Too many idle connections for this tunnel.')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: ${UPGRADE_PROTOCOL}\r\nConnection: Upgrade\r\n\r\n`)
    socket.setNoDelay(true)
    socket.setKeepAlive(true, KEEPALIVE_MS)
    socket.setTimeout(IDLE_DATA_SOCKET_MS, () => socket.destroy())
    registry.addSocket(tunnel, socket)
  }

  async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (!(socket instanceof Socket)) return void socket.destroy()
    if (!isOriginForm(req.url)) return rejectSocket(socket, 400, 'Bad request target.')
    const route = classifyHost(req.headers.host, apex)
    if (route.kind === 'tunnel') return forwardUpgrade(ctx, route.name, req, socket, head)
    const isConnect = pathOf(req.url) === PATH_CONNECT && req.headers.upgrade?.toLowerCase() === UPGRADE_PROTOCOL
    if (route.kind === 'apex' && isConnect) return acceptDataSocket(req, socket, head)
    rejectSocket(socket, 404, 'Unknown host.')
  }

  const server = createServer()
  const sockets = new Set<Socket>()
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    handleRequest(req, res).catch(() => sendText(res, 500, 'Internal gateway error.'))
  })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    handleUpgrade(req, socket, head).catch(() => socket.destroy())
  })

  return {
    server,
    publicUrl,
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(options.port ?? DEFAULT_GATEWAY_PORT, options.host ?? DEFAULT_GATEWAY_HOST, () => {
          server.off('error', reject)
          const address = server.address()
          if (publicUrl.port === '0' && address && typeof address === 'object') publicUrl.port = String(address.port)
          resolve(publicUrl)
        })
      })
    },
    close() {
      registry.removeAll()
      for (const socket of sockets) socket.destroy()
      if (!server.listening) return Promise.resolve()
      return new Promise(resolve => server.close(() => resolve()))
    },
  }
}
