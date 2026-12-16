import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http'

export type HostHeaderMode = 'rewrite' | 'preserve'

/** Headers that apply to one connection only (RFC 9110 section 7.6.1). */
const HOP_BY_HOP = [
  'connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade',
]

/** Forwarding headers the gateway always sets itself, never trusting the visitor's copy. */
const FORWARDING = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip']

export function stripHopByHop(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const listed = String(headers.connection ?? '')
    .split(',')
    .map(token => token.trim().toLowerCase())
    .filter(Boolean)
  const drop = new Set([...HOP_BY_HOP, ...listed])
  const out: OutgoingHttpHeaders = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && !drop.has(key)) out[key] = value
  }
  return out
}

export interface ForwardInfo {
  /** Host header the visitor used, for example "myapp.tunnel.example.com". */
  publicHost: string
  proto: 'http' | 'https'
  clientIp: string
  targetPort: number
  hostHeader: HostHeaderMode
  upgrade: boolean
}

/** Headers to send to the developer's app for one visitor request. */
export function buildForwardHeaders(headers: IncomingHttpHeaders, info: ForwardInfo): OutgoingHttpHeaders {
  const out = stripHopByHop(headers)
  for (const key of FORWARDING) delete out[key]
  out.host = info.hostHeader === 'rewrite' ? `localhost:${info.targetPort}` : info.publicHost
  out['x-forwarded-host'] = info.publicHost
  out['x-forwarded-proto'] = info.proto
  out['x-forwarded-for'] = info.clientIp
  if (info.upgrade && typeof headers.upgrade === 'string') {
    out.connection = 'Upgrade'
    out.upgrade = headers.upgrade
  } else {
    out.connection = 'close'
  }
  return out
}

/** Serialize an HTTP/1.1 request head, used to replay upgrade requests over a raw socket. */
export function serializeRequestHead(method: string, path: string, headers: OutgoingHttpHeaders): string {
  let head = `${method} ${path} HTTP/1.1\r\n`
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value]) head += `${key}: ${item}\r\n`
  }
  return head + '\r\n'
}
