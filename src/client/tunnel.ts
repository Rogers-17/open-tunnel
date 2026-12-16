import type { ClientRequest } from 'node:http'
import type { Socket } from 'node:net'
import {
  DEFAULT_CLIENT_SOCKETS,
  FIRST_SOCKET_TIMEOUT_MS,
  KEEPALIVE_MS,
  PROTOCOL_VERSION,
  RECONNECT_MAX_MS,
  RECONNECT_MIN_MS,
  REQUEST_TIMEOUT_MS,
  UNREGISTER_TIMEOUT_MS,
  UPGRADE_PROTOCOL,
} from '../shared/constants.ts'
import type { HostHeaderMode } from '../shared/headers.ts'
import { validateName } from '../shared/names.ts'
import {
  HEADER_TUNNEL_ID,
  HEADER_VERSION,
  PATH_CONNECT,
  PATH_TUNNELS,
  errorMessage,
  isValidPort,
  parseRegisterResponse,
  type RegisterRequest,
  type RegisterResponse,
} from '../shared/protocol.ts'
import { parseServerUrl } from './args.ts'
import { LocalTarget, parseRequestLine, type RequestInfo } from './forward.ts'
import { describeNetworkError, requestFor, requestJson } from './http.ts'

export type { RequestInfo } from './forward.ts'

export type TunnelEvent =
  | { type: 'disconnected'; reason: string }
  | { type: 'reconnected' }
  | { type: 'url-changed'; url: string }
  | { type: 'fatal'; message: string }
  /** An anonymous link reached the end of its lifetime. The tunnel is already closed. */
  | { type: 'expired' }

export interface TunnelOptions {
  /** Gateway URL, for example "https://tunnel.example.com". */
  server: string | URL
  /** Client token. Without one, an open gateway creates an anonymous, temporary tunnel. */
  token?: string
  /** Local port of the app to share. */
  port: number
  /** Requested subdomain. Random when omitted. */
  name?: string
  hostHeader?: HostHeaderMode
  /** Idle connections to keep open to the gateway. */
  sockets?: number
  onRequest?: (request: RequestInfo) => void
  onEvent?: (event: TunnelEvent) => void
}

export interface Tunnel {
  /** Public URL. Changes only if the name was lost while offline (see the url-changed event). */
  readonly url: string
  readonly name: string
  /** True for a tokenless tunnel on an open gateway. */
  readonly anonymous: boolean
  /** When an anonymous tunnel ends. Undefined for token tunnels. */
  readonly expiresAt: Date | undefined
  close(): Promise<void>
}

/** Below this much remaining lifetime, losing an anonymous tunnel is reported as expiry. */
const EXPIRY_MARGIN_MS = 60_000

export class TunnelOpenError extends Error {
  readonly status: number | undefined

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'TunnelOpenError'
    this.status = status
  }
}

interface ClientConfig {
  server: URL
  token: string | undefined
  port: number
  name: string | undefined
  hostHeader: HostHeaderMode
  sockets: number
  onRequest: ((request: RequestInfo) => void) | undefined
  onEvent: ((event: TunnelEvent) => void) | undefined
}

class TunnelClient implements Tunnel {
  readonly #config: ClientConfig
  readonly #local: LocalTarget
  readonly #idle = new Set<Socket>()
  readonly #active = new Set<Socket>()
  readonly #requests = new Set<ClientRequest>()
  #session: RegisterResponse | undefined
  #pending = 0
  #closed = false
  #ready = false
  #offline = false
  #reregistering = false
  #backoffMs = RECONNECT_MIN_MS
  #retryTimer: NodeJS.Timeout | undefined
  #expiryTimer: NodeJS.Timeout | undefined
  #onReady: (() => void) | undefined
  #onFailed: ((error: Error) => void) | undefined

  constructor(config: ClientConfig) {
    this.#config = config
    this.#local = new LocalTarget(config.port)
  }

  get url(): string {
    return this.#session?.url ?? ''
  }

  get name(): string {
    return this.#session?.name ?? ''
  }

  get anonymous(): boolean {
    return this.#session?.anonymous ?? false
  }

  get expiresAt(): Date | undefined {
    const value = this.#session?.expiresAt
    return value === undefined ? undefined : new Date(value)
  }

  /** Register, open the pool and wait for the first data connection. */
  async start(): Promise<void> {
    this.#session = await this.#register(this.#config.name)
    const ready = new Promise<void>((resolve, reject) => {
      this.#onReady = resolve
      this.#onFailed = reject
    })
    ready.catch(() => {}) // a late failure after the timeout must not become an unhandled rejection
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new TunnelOpenError('Registered with the gateway, but could not open a data connection. Check that your proxy (Caddy) passes Upgrade requests through.'))
      }, FIRST_SOCKET_TIMEOUT_MS)
    })
    this.#refill()
    try {
      await Promise.race([ready, timeout])
      this.#ready = true
    } finally {
      clearTimeout(timer)
    }
    this.#armExpiry()
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#retryTimer)
    clearTimeout(this.#expiryTimer)
    for (const req of this.#requests) req.destroy()
    for (const socket of [...this.#idle, ...this.#active]) socket.destroy()
    if (this.#session) await this.#unregister(this.#session)
  }

  #emit(event: TunnelEvent): void {
    this.#config.onEvent?.(event)
  }

  async #register(name: string | undefined): Promise<RegisterResponse> {
    const { server, token, port, hostHeader } = this.#config
    const body: RegisterRequest = name === undefined ? { port, hostHeader } : { name, port, hostHeader }
    let response
    try {
      response = await requestJson(new URL(PATH_TUNNELS, server), {
        method: 'POST',
        headers: token === undefined
          ? { 'content-type': 'application/json' }
          : { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        timeoutMs: REQUEST_TIMEOUT_MS,
      })
    } catch (error) {
      throw new TunnelOpenError(describeNetworkError(error, server))
    }
    if (response.status !== 201) {
      throw new TunnelOpenError(errorMessage(response.body, `The gateway answered HTTP ${response.status}.`), response.status)
    }
    const parsed = parseRegisterResponse(response.body)
    if (!parsed.ok) throw new TunnelOpenError(parsed.error)
    return parsed.value
  }

  async #unregister(session: RegisterResponse): Promise<void> {
    try {
      await requestJson(new URL(`${PATH_TUNNELS}/${session.id}`, this.#config.server), {
        method: 'DELETE',
        headers: { authorization: `Bearer ${session.secret}` },
        timeoutMs: UNREGISTER_TIMEOUT_MS,
      })
    } catch {
      // Best effort: the gateway also expires tunnels whose connections are gone.
    }
  }

  #refill(): void {
    const session = this.#session
    if (this.#closed || !session || this.#retryTimer || this.#reregistering) return
    const target = Math.min(this.#config.sockets, session.maxSockets)
    while (this.#idle.size + this.#pending < target) this.#openSocket(session)
  }

  #scheduleRetry(): void {
    if (this.#closed || this.#retryTimer) return
    const delay = this.#backoffMs + Math.floor((Math.random() * this.#backoffMs) / 2)
    this.#backoffMs = Math.min(this.#backoffMs * 2, RECONNECT_MAX_MS)
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined
      this.#refill()
    }, delay)
  }

  #openSocket(session: RegisterResponse): void {
    this.#pending += 1
    let settled = false
    const settle = (): boolean => {
      if (settled) return false
      settled = true
      this.#pending -= 1
      clearTimeout(timer)
      this.#requests.delete(req)
      return true
    }
    const url = new URL(PATH_CONNECT, this.#config.server)
    const req = requestFor(url)(url, {
      method: 'GET',
      headers: {
        connection: 'Upgrade',
        upgrade: UPGRADE_PROTOCOL,
        authorization: `Bearer ${session.secret}`,
        [HEADER_TUNNEL_ID]: session.id,
        [HEADER_VERSION]: PROTOCOL_VERSION,
      },
    })
    this.#requests.add(req)
    const timer = setTimeout(() => req.destroy(new Error('Timed out connecting to the gateway.')), REQUEST_TIMEOUT_MS)
    req.on('upgrade', (_res, socket: Socket, head: Buffer) => {
      if (!settle() || this.#closed || session !== this.#session) {
        socket.destroy()
        this.#refill()
        return
      }
      this.#onSocket(session, socket, head)
    })
    req.on('response', res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        if (settle()) this.#onRejected(session, res.statusCode ?? 0, Buffer.concat(chunks).toString('utf8').trim())
      })
      res.on('error', () => {
        if (settle()) this.#onConnectFailed(new Error('The gateway closed the connection.'))
      })
    })
    req.on('error', error => {
      if (settle()) this.#onConnectFailed(error)
    })
    req.end()
  }

  #onSocket(session: RegisterResponse, socket: Socket, head: Buffer): void {
    this.#markOnline()
    socket.setNoDelay(true)
    socket.setKeepAlive(true, KEEPALIVE_MS)
    socket.on('error', () => socket.destroy())
    this.#idle.add(socket)
    let used = false
    const use = (chunk: Buffer): void => {
      if (used) return
      used = true
      socket.pause()
      this.#idle.delete(socket)
      this.#active.add(socket)
      this.#refill()
      const request = parseRequestLine(chunk)
      if (request) this.#config.onRequest?.(request)
      this.#local.pipe(socket, chunk)
    }
    socket.once('close', () => {
      this.#idle.delete(socket)
      this.#active.delete(socket)
      // An unused socket closed: the gateway restarted or timed it out. Replace it (with backoff).
      if (!used && !this.#closed && session === this.#session) this.#scheduleRetry()
    })
    if (head.length > 0) {
      use(head)
    } else {
      socket.once('data', use)
      socket.resume()
    }
    this.#refill()
  }

  #markOnline(): void {
    this.#backoffMs = RECONNECT_MIN_MS
    this.#onReady?.()
    if (this.#offline) {
      this.#offline = false
      this.#emit({ type: 'reconnected' })
    }
  }

  #onConnectFailed(error: unknown): void {
    if (this.#closed) return
    if (this.#ready && !this.#offline) {
      this.#offline = true
      this.#emit({ type: 'disconnected', reason: describeNetworkError(error, this.#config.server) })
    }
    this.#scheduleRetry()
  }

  #onRejected(session: RegisterResponse, status: number, message: string): void {
    if (this.#closed) return
    if (session !== this.#session) return this.#refill()
    if (status === 404 || status === 401) {
      return session.anonymous ? this.#anonymousEnded(session) : void this.#reregister()
    }
    if (status === 429) return this.#scheduleRetry()
    if (status === 400) return this.#fatal(message || 'The gateway rejected the connection.')
    this.#onConnectFailed(new Error(`The gateway answered HTTP ${status}.`))
  }

  #fatal(message: string): void {
    if (!this.#ready) {
      this.#onFailed?.(new TunnelOpenError(message))
      return
    }
    this.#emit({ type: 'fatal', message })
    void this.close()
  }

  #armExpiry(): void {
    clearTimeout(this.#expiryTimer)
    const expiresAt = this.expiresAt
    if (this.#closed || expiresAt === undefined) return
    this.#expiryTimer = setTimeout(() => this.#expire(), Math.max(0, expiresAt.getTime() - Date.now()))
  }

  #expire(): void {
    if (this.#closed) return
    void this.close().then(() => this.#emit({ type: 'expired' }))
  }

  /**
   * The gateway no longer knows an anonymous tunnel. Anonymous links are never renewed
   * silently: the link expired, hit a limit, was banned, or the gateway restarted.
   */
  #anonymousEnded(session: RegisterResponse): void {
    const remaining = session.expiresAt === undefined ? 0 : Date.parse(session.expiresAt) - Date.now()
    if (remaining < EXPIRY_MARGIN_MS) return this.#expire()
    this.#fatal('The gateway closed your anonymous link (it restarted, or the link hit a limit). Run open-tunnel again for a new link.')
  }

  /** The gateway forgot this tunnel (restart or grace period expired): register again. */
  async #reregister(): Promise<void> {
    if (this.#reregistering || this.#closed) return
    this.#reregistering = true
    const previous = this.#session
    let next: RegisterResponse | undefined
    try {
      try {
        next = await this.#register(previous?.name ?? this.#config.name)
      } catch (error) {
        if (!(error instanceof TunnelOpenError) || error.status !== 409) throw error
        next = await this.#register(undefined)
      }
    } catch (error) {
      this.#reregistering = false
      if (error instanceof TunnelOpenError && error.status === 401) {
        return this.#fatal('The gateway no longer accepts your token. Ask the gateway owner for a new OPEN_TUNNEL_TOKEN.')
      }
      if (error instanceof TunnelOpenError && error.status === 403) return this.#fatal(error.message)
      return this.#onConnectFailed(error)
    }
    this.#reregistering = false
    if (this.#closed) return void this.#unregister(next)
    this.#session = next
    for (const socket of this.#idle) socket.destroy()
    if (previous && next.url !== previous.url) this.#emit({ type: 'url-changed', url: next.url })
    this.#refill()
  }
}

/** Register with the gateway and start forwarding visitors to localhost:<port>. */
export async function openTunnel(options: TunnelOptions): Promise<Tunnel> {
  const server = parseServerUrl(String(options.server))
  if (!server.ok) throw new TunnelOpenError(server.error)
  if (!isValidPort(options.port)) throw new TunnelOpenError(`Invalid port ${options.port}. Use 1-65535.`)
  let name: string | undefined
  if (options.name !== undefined) {
    const valid = validateName(options.name)
    if (!valid.ok) throw new TunnelOpenError(valid.error)
    name = valid.value
  }
  const client = new TunnelClient({
    server: server.value,
    token: options.token,
    port: options.port,
    name,
    hostHeader: options.hostHeader ?? 'rewrite',
    sockets: options.sockets ?? DEFAULT_CLIENT_SOCKETS,
    onRequest: options.onRequest,
    onEvent: options.onEvent,
  })
  try {
    await client.start()
  } catch (error) {
    await client.close()
    throw error
  }
  return client
}
