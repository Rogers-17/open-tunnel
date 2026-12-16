export type HostRoute =
  | { kind: 'apex' }
  | { kind: 'tunnel'; name: string }
  | { kind: 'unknown' }

/** Lowercased hostname without port, or undefined for IPv6 literals and malformed values. */
export function hostnameOf(host: string | undefined | null): string | undefined {
  if (!host) return undefined
  const value = host.trim().toLowerCase()
  if (value.startsWith('[')) return undefined
  const hostname = value.replace(/:\d+$/, '').replace(/\.$/, '')
  if (!hostname || hostname.includes(':') || hostname.length > 253) return undefined
  return hostname
}

/** Classify a Host header against the gateway's apex host (for example "tunnel.example.com"). */
export function classifyHost(host: string | undefined | null, apex: string): HostRoute {
  const hostname = hostnameOf(host)
  if (!hostname) return { kind: 'unknown' }
  if (hostname === apex) return { kind: 'apex' }
  const suffix = '.' + apex
  if (hostname.endsWith(suffix)) {
    const label = hostname.slice(0, -suffix.length)
    if (label && !label.includes('.')) return { kind: 'tunnel', name: label }
  }
  return { kind: 'unknown' }
}

export function isLoopback(address: string | undefined): boolean {
  if (!address) return false
  return address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}

function normalizeIp(address: string | undefined): string {
  if (!address) return 'unknown'
  return address.startsWith('::ffff:') ? address.slice(7) : address
}

/**
 * The visitor's IP. X-Forwarded-For is trusted only when the TCP peer is loopback
 * (Caddy on the same machine), and only its last entry, which Caddy appended.
 */
export function visitorIp(peer: string | undefined, forwardedFor: string | string[] | undefined): string {
  if (!isLoopback(peer) || typeof forwardedFor !== 'string') return normalizeIp(peer)
  const last = forwardedFor.split(',').pop()?.trim()
  return last ? normalizeIp(last) : normalizeIp(peer)
}

/** True for a request target in origin form ("/path"), which is the only form the gateway accepts. */
export function isOriginForm(url: string | undefined): url is string {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//')
}

export function pathOf(url: string | undefined): string {
  return (url ?? '/').split('?', 1)[0] || '/'
}
