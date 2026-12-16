import type { HostHeaderMode } from './headers.ts'
import { err, ok, type Result } from './result.ts'

export const HEADER_TUNNEL_ID = 'x-open-tunnel-id'
export const HEADER_VERSION = 'x-open-tunnel-version'

export const PATH_TUNNELS = '/api/tunnels'
export const PATH_CONNECT = '/api/connect'
export const PATH_CADDY_ASK = '/_caddy/ask'
export const PATH_HEALTH = '/healthz'
/** Gateway-owned paths on anonymous tunnel hosts. Never forwarded to the app. */
export const PATH_GATEWAY_PREFIX = '/__open-tunnel/'
export const PATH_CONTINUE = '/__open-tunnel/continue'
/** Owner-only routes, answered for direct loopback requests only. */
export const PATH_ADMIN_PREFIX = '/_admin/'
export const PATH_ADMIN_TUNNELS = '/_admin/tunnels'
export const PATH_ADMIN_BAN = '/_admin/ban'
export const PATH_ADMIN_UNBAN = '/_admin/unban'

export interface RegisterRequest {
  name?: string
  port: number
  hostHeader: HostHeaderMode
}

export interface RegisterResponse {
  id: string
  name: string
  url: string
  secret: string
  maxSockets: number
  /** True for a tokenless tunnel on an open gateway. */
  anonymous?: boolean
  /** ISO 8601 time when an anonymous tunnel ends. */
  expiresAt?: string
}

export interface ErrorBody {
  error: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isValidPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535
}

export function parseRegisterRequest(raw: unknown): Result<RegisterRequest> {
  if (!isRecord(raw)) return err('Body must be a JSON object.')
  const { name, port, hostHeader = 'rewrite' } = raw
  if (!isValidPort(port)) return err('port must be an integer from 1 to 65535.')
  if (name !== undefined && typeof name !== 'string') return err('name must be a string.')
  if (hostHeader !== 'rewrite' && hostHeader !== 'preserve') return err('hostHeader must be "rewrite" or "preserve".')
  return ok(name === undefined ? { port, hostHeader } : { name, port, hostHeader })
}

export function parseRegisterResponse(raw: unknown): Result<RegisterResponse> {
  const invalid = err('Unexpected response from the gateway. Are the client and gateway the same version?')
  if (!isRecord(raw)) return invalid
  const { id, name, url, secret, maxSockets, anonymous, expiresAt } = raw
  if (typeof id !== 'string' || typeof name !== 'string' || typeof url !== 'string' || typeof secret !== 'string') return invalid
  if (typeof maxSockets !== 'number' || !Number.isInteger(maxSockets) || maxSockets < 1) return invalid
  if (anonymous !== undefined && typeof anonymous !== 'boolean') return invalid
  if (expiresAt !== undefined && (typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt)))) return invalid
  const response: RegisterResponse = { id, name, url, secret, maxSockets }
  if (anonymous) response.anonymous = true
  if (typeof expiresAt === 'string') response.expiresAt = expiresAt
  return ok(response)
}

export function errorMessage(raw: unknown, fallback: string): string {
  return isRecord(raw) && typeof raw.error === 'string' && raw.error ? raw.error : fallback
}
