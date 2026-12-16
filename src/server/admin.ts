import type { IncomingMessage, ServerResponse } from 'node:http'
import { PATH_ADMIN_BAN, PATH_ADMIN_TUNNELS, PATH_ADMIN_UNBAN } from '../shared/protocol.ts'
import type { AnonymousPolicy } from './anonymous.ts'
import { pathOf } from './hosts.ts'
import { timestamp } from './log.ts'
import type { Registry, TunnelRecord } from './registry.ts'
import { sendJson } from './respond.ts'

export interface AdminContext {
  registry: Registry
  policy: AnonymousPolicy
  log: (line: string) => void
}

export interface TunnelSummary {
  name: string
  anonymous: boolean
  creatorIp: string
  port: number
  createdAt: string
  expiresAt: string | null
  connections: number
  bytes: number
}

function summarize(tunnel: TunnelRecord): TunnelSummary {
  return {
    name: tunnel.name,
    anonymous: tunnel.anonymous,
    creatorIp: tunnel.creatorIp,
    port: tunnel.port,
    createdAt: new Date(tunnel.createdAt).toISOString(),
    expiresAt: tunnel.expiresAt === undefined ? null : new Date(tunnel.expiresAt).toISOString(),
    connections: tunnel.connected,
    bytes: tunnel.bytes,
  }
}

function ban(ctx: AdminContext, params: URLSearchParams, res: ServerResponse): void {
  const name = params.get('name')
  if (name !== null) {
    const tunnel = ctx.registry.get(name.toLowerCase())
    if (!tunnel) return sendJson(res, 404, { error: `No tunnel named "${name}".` })
    const ip = tunnel.anonymous ? ctx.policy.ban(tunnel.creatorIp) : undefined
    if (ip) ctx.log(`${timestamp()} banned ${ip}`)
    ctx.registry.remove(tunnel, 'banned')
    const note = tunnel.anonymous ? undefined : 'Token tunnel removed. Remove its token from OPEN_TUNNEL_TOKENS to stop it coming back.'
    return sendJson(res, 200, { removed: [tunnel.name], banned: ip ?? null, note: note ?? null })
  }
  const ip = ctx.policy.ban(params.get('ip') ?? '')
  if (!ip) return sendJson(res, 400, { error: 'Pass ?name=<tunnel> or ?ip=<address>.' })
  ctx.log(`${timestamp()} banned ${ip}`)
  const removed: string[] = []
  for (const tunnel of ctx.registry.list()) {
    if (tunnel.anonymous && tunnel.creatorIp === ip) {
      removed.push(tunnel.name)
      ctx.registry.remove(tunnel, 'banned')
    }
  }
  sendJson(res, 200, { removed, banned: ip, note: null })
}

function unban(ctx: AdminContext, params: URLSearchParams, res: ServerResponse): void {
  const ip = ctx.policy.unban(params.get('ip') ?? '')
  if (!ip) return sendJson(res, 400, { error: 'Pass ?ip=<address>.' })
  ctx.log(`${timestamp()} unbanned ${ip}`)
  sendJson(res, 200, { unbanned: ip })
}

/** Owner-only routes. The caller must already have checked that the request is direct loopback. */
export function handleAdmin(ctx: AdminContext, req: IncomingMessage, res: ServerResponse): void {
  const path = pathOf(req.url)
  const params = new URL(req.url ?? '/', 'http://gateway.invalid').searchParams
  if (path === PATH_ADMIN_TUNNELS) {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Use GET.' })
    return sendJson(res, 200, { tunnels: ctx.registry.list().map(summarize), banned: ctx.policy.banned() })
  }
  if (path === PATH_ADMIN_BAN || path === PATH_ADMIN_UNBAN) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Use POST.' })
    return path === PATH_ADMIN_BAN ? ban(ctx, params, res) : unban(ctx, params, res)
  }
  sendJson(res, 404, { error: 'Not found.' })
}
