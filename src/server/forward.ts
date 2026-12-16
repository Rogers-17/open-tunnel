import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { ACK_COOKIE, WEBSOCKET_IDLE_MS } from '../shared/constants.ts'
import { buildForwardHeaders, serializeRequestHead, stripHopByHop, type ForwardInfo } from '../shared/headers.ts'
import { PATH_CONTINUE, PATH_GATEWAY_PREFIX } from '../shared/protocol.ts'
import { err, ok, type Result } from '../shared/result.ts'
import { pathOf, visitorIp } from './hosts.ts'
import { formatRequestLog } from './log.ts'
import type { RateLimiter } from './ratelimit.ts'
import { TunnelError, type Registry, type TunnelRecord } from './registry.ts'
import { rejectSocket, sendText } from './respond.ts'
import { ackCookie, continueTarget, PAGE_HEADERS, shouldWarn, warningPage } from './warning.ts'

export interface ForwardContext {
  registry: Registry
  limiter: RateLimiter
  proto: 'http' | 'https'
  socketWaitMs: number
  upstreamIdleMs: number
  /** Report-abuse link on the warning page. Set on open gateways. */
  abuseUrl: string | undefined
  /** Traffic an anonymous tunnel may relay before it is closed. */
  anonMaxBytes: number
  log: (line: string) => void
}

const TOO_MANY = 'Too many requests. Try again in a minute.'

function notFound(name: string): string {
  return `No tunnel named "${name}" is running. The link may have expired.`
}

async function acquire(ctx: ForwardContext, tunnel: TunnelRecord): Promise<Result<Socket, TunnelError>> {
  try {
    const socket = await ctx.registry.take(tunnel, ctx.socketWaitMs)
    socket.setTimeout(0)
    return ok(socket)
  } catch (error) {
    return err(error instanceof TunnelError ? error : new TunnelError(502, 'Tunnel unavailable.'))
  }
}

function forwardInfo(ctx: ForwardContext, tunnel: TunnelRecord, req: IncomingMessage, ip: string, upgrade: boolean): ForwardInfo {
  const info: ForwardInfo = {
    publicHost: req.headers.host ?? '',
    proto: ctx.proto,
    clientIp: ip,
    targetPort: tunnel.port,
    hostHeader: tunnel.hostHeader,
    upgrade,
  }
  if (tunnel.anonymous) info.dropCookie = ACK_COOKIE
  return info
}

/** Counts relayed bytes and closes an anonymous tunnel once it crosses its traffic limit. */
function meter(ctx: ForwardContext, tunnel: TunnelRecord): (chunk: Buffer) => void {
  return chunk => {
    tunnel.bytes += chunk.length
    if (tunnel.anonymous && tunnel.bytes > ctx.anonMaxBytes) ctx.registry.remove(tunnel, 'traffic limit reached')
  }
}

/**
 * Pages the gateway answers itself on anonymous tunnels: the warning page and its Continue link.
 * Returns true when the request was handled here.
 */
function answerGatewayPage(ctx: ForwardContext, tunnel: TunnelRecord, req: IncomingMessage, res: ServerResponse): boolean {
  const path = pathOf(req.url)
  if (path.startsWith(PATH_GATEWAY_PREFIX)) {
    if (path === PATH_CONTINUE && req.method === 'GET') {
      res.writeHead(303, {
        location: continueTarget(req.url),
        'set-cookie': ackCookie(ctx.proto === 'https'),
        'cache-control': 'no-store',
        'content-length': 0,
      })
      res.end()
    } else {
      sendText(res, 404, 'Not found.')
    }
    return true
  }
  if (ctx.abuseUrl !== undefined && shouldWarn(req.method, req.headers)) {
    const body = warningPage(req.headers.host ?? tunnel.name, req.url ?? '/', ctx.abuseUrl)
    res.writeHead(200, { ...PAGE_HEADERS, 'content-length': Buffer.byteLength(body) })
    res.end(body)
    return true
  }
  return false
}

/** Forward one ordinary visitor request over a data socket and stream the response back. */
export async function forwardHttp(ctx: ForwardContext, name: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const tunnel = ctx.registry.get(name)
  if (!tunnel) return sendText(res, 404, notFound(name))
  const ip = visitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for'])
  if (!ctx.limiter.allow(ip)) return sendText(res, 429, TOO_MANY)

  const started = Date.now()
  res.once('close', () => {
    const status = res.headersSent ? res.statusCode : 0
    ctx.log(formatRequestLog({ name, method: req.method, url: req.url, status, started, ip }))
  })
  if (tunnel.anonymous && answerGatewayPage(ctx, tunnel, req, res)) return

  const acquired = await acquire(ctx, tunnel)
  if (!acquired.ok) return sendText(res, acquired.error.status, acquired.error.message)
  const socket = acquired.value
  if (req.socket.destroyed) {
    socket.destroy()
    return
  }

  const upstream = httpRequest({
    method: req.method,
    path: req.url,
    headers: buildForwardHeaders(req.headers, forwardInfo(ctx, tunnel, req, ip, false)),
    createConnection: () => socket,
  })
  let timedOut = false
  upstream.setTimeout(ctx.upstreamIdleMs, () => {
    timedOut = true
    upstream.destroy()
  })
  const count = meter(ctx, tunnel)
  upstream.on('response', response => {
    response.on('data', count)
    res.writeHead(response.statusCode ?? 502, stripHopByHop(response.headers))
    response.pipe(res)
    response.on('error', () => res.destroy())
    response.on('close', () => {
      if (!response.complete) res.destroy()
    })
  })
  upstream.on('error', () => {
    socket.destroy()
    if (res.headersSent) res.destroy()
    else if (timedOut) sendText(res, 504, 'The local app took too long to respond.')
    else sendText(res, 502, "Lost the connection to the developer's machine.")
  })
  upstream.on('close', () => socket.destroy())
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy()
  })
  req.on('error', () => upstream.destroy())
  req.on('data', count)
  req.pipe(upstream)
}

function parseStatus(chunk: Buffer): number {
  const match = /^HTTP\/1\.[01] (\d{3})/.exec(chunk.toString('latin1', 0, 16))
  return match?.[1] ? Number(match[1]) : 0
}

/** Forward a visitor's WebSocket (or other) upgrade and pipe bytes both ways until either side closes. */
export async function forwardUpgrade(ctx: ForwardContext, name: string, req: IncomingMessage, visitor: Duplex, head: Buffer): Promise<void> {
  const tunnel = ctx.registry.get(name)
  if (!tunnel) return rejectSocket(visitor, 404, notFound(name))
  const ip = visitorIp(req.socket.remoteAddress, req.headers['x-forwarded-for'])
  if (!ctx.limiter.allow(ip)) return rejectSocket(visitor, 429, TOO_MANY)

  const started = Date.now()
  const acquired = await acquire(ctx, tunnel)
  if (!acquired.ok) return rejectSocket(visitor, acquired.error.status, acquired.error.message)
  const data = acquired.value
  if (visitor.destroyed) {
    data.destroy()
    return
  }

  let status = 0
  let finished = false
  const finish = (): void => {
    if (finished) return
    finished = true
    visitor.destroy()
    data.destroy()
    ctx.log(formatRequestLog({ name, method: req.method, url: req.url, status, started, ip }))
  }
  data.once('data', (chunk: Buffer) => {
    status = parseStatus(chunk)
  })
  for (const side of [visitor, data]) {
    side.on('error', finish)
    side.on('close', finish)
  }
  data.setTimeout(WEBSOCKET_IDLE_MS, finish)
  const count = meter(ctx, tunnel)
  visitor.on('data', count)
  data.on('data', count)

  const headers = buildForwardHeaders(req.headers, forwardInfo(ctx, tunnel, req, ip, true))
  data.write(serializeRequestHead(req.method ?? 'GET', req.url ?? '/', headers))
  if (head.length > 0) data.write(head)
  visitor.pipe(data)
  data.pipe(visitor)
}
