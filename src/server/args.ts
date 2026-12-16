import { isIP } from 'node:net'
import { parseArgs } from 'node:util'
import { ANON_TTL_MS, DEFAULT_GATEWAY_HOST, DEFAULT_GATEWAY_PORT, MIN_TOKEN_LENGTH } from '../shared/constants.ts'
import { isValidPort } from '../shared/protocol.ts'
import { err, ok, type Result } from '../shared/result.ts'
import { normalizeBanIp } from './anonymous.ts'

export const SERVER_USAGE = `Usage: open-tunnel-server --public-url <url> [options]

Run the open-tunnel gateway. Put Caddy (or another TLS proxy) in front of it.

Options:
  --public-url <url>   Public base URL, e.g. https://tunnel.example.com (or $OPEN_TUNNEL_PUBLIC_URL)
  --port <port>        Port to listen on (default: $OPEN_TUNNEL_PORT or ${DEFAULT_GATEWAY_PORT})
  --host <address>     Address to bind (default: ${DEFAULT_GATEWAY_HOST})
  --open               Let anyone create tunnels without a token (or $OPEN_TUNNEL_OPEN=true).
                       Anonymous tunnels get random names, last ${ANON_TTL_MS / 60_000} minutes and show
                       visitors a warning page. Needs --abuse-url and a wildcard certificate.
  --abuse-url <url>    https:// link for abuse reports, shown on the warning page
                       (or $OPEN_TUNNEL_ABUSE_URL)
  -h, --help           Show this help
  -v, --version        Show the version

Environment:
  OPEN_TUNNEL_TOKENS      Comma-separated client tokens, each at least ${MIN_TOKEN_LENGTH} characters.
                          Required unless --open is set.
  OPEN_TUNNEL_BANNED_IPS  Comma-separated addresses that may not create anonymous tunnels.

Generate a token:
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`

export interface ServerOptions {
  publicUrl: URL
  port: number
  host: string
  tokens: string[]
  open: boolean
  abuseUrl: string | undefined
  bannedIps: string[]
}

export type ServerCommand = { kind: 'help' } | { kind: 'version' } | { kind: 'run'; options: ServerOptions }

type Env = Readonly<Record<string, string | undefined>>

export function parsePublicUrl(value: string): Result<URL> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return err(`"${value}" is not a valid URL. Example: https://tunnel.example.com`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return err('--public-url must start with https:// (or http:// for local testing).')
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    return err('--public-url must be a bare origin without a path, e.g. https://tunnel.example.com')
  }
  if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) {
    return err('--public-url needs a domain name, not an IP address, because tunnels are subdomains of it.')
  }
  return ok(url)
}

function splitList(value: string | undefined): string[] {
  return (value ?? '').split(',').map(item => item.trim()).filter(Boolean)
}

/** Client tokens. An open gateway may run without any. */
export function parseTokens(value: string | undefined, open = false): Result<string[]> {
  const tokens = splitList(value)
  if (tokens.length === 0 && !open) {
    return err('OPEN_TUNNEL_TOKENS is not set. Generate a token with:\n  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64url\'))"')
  }
  if (tokens.some(token => token.length < MIN_TOKEN_LENGTH)) {
    return err(`Every token in OPEN_TUNNEL_TOKENS must be at least ${MIN_TOKEN_LENGTH} characters.`)
  }
  return ok(tokens)
}

export function parseAbuseUrl(value: string): Result<string> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return err(`"${value}" is not a valid --abuse-url. Example: https://github.com/you/open-tunnel/issues/new`)
  }
  if (url.protocol !== 'https:') return err('--abuse-url must start with https://')
  return ok(url.href)
}

export function parseBannedIps(value: string | undefined): Result<string[]> {
  const ips: string[] = []
  for (const item of splitList(value)) {
    const ip = normalizeBanIp(item)
    if (!ip) return err(`OPEN_TUNNEL_BANNED_IPS contains "${item}", which is not an IP address.`)
    ips.push(ip)
  }
  return ok(ips)
}

function isTruthy(value: string | undefined): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase())
}

export function parseServerArgs(argv: readonly string[], env: Env): Result<ServerCommand> {
  let parsed
  try {
    parsed = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        'public-url': { type: 'string' },
        port: { type: 'string' },
        host: { type: 'string' },
        open: { type: 'boolean' },
        'abuse-url': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    })
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error))
  }
  const { values } = parsed
  if (values.help) return ok({ kind: 'help' })
  if (values.version) return ok({ kind: 'version' })

  const publicValue = values['public-url'] ?? env.OPEN_TUNNEL_PUBLIC_URL
  if (!publicValue) return err('Missing --public-url, e.g. --public-url https://tunnel.example.com')
  const publicUrl = parsePublicUrl(publicValue)
  if (!publicUrl.ok) return publicUrl

  const portValue = values.port ?? env.OPEN_TUNNEL_PORT ?? String(DEFAULT_GATEWAY_PORT)
  const port = /^\d+$/.test(portValue) ? Number(portValue) : NaN
  if (!isValidPort(port)) return err(`"${portValue}" is not a valid port (1-65535).`)

  const open = values.open ?? isTruthy(env.OPEN_TUNNEL_OPEN)
  const tokens = parseTokens(env.OPEN_TUNNEL_TOKENS, open)
  if (!tokens.ok) return tokens

  const abuseValue = values['abuse-url'] ?? env.OPEN_TUNNEL_ABUSE_URL
  let abuseUrl: string | undefined
  if (abuseValue) {
    const parsedAbuse = parseAbuseUrl(abuseValue)
    if (!parsedAbuse.ok) return parsedAbuse
    abuseUrl = parsedAbuse.value
  }
  if (open && !abuseUrl) {
    return err('--open needs --abuse-url (or OPEN_TUNNEL_ABUSE_URL) so visitors can report phishing, e.g. https://github.com/you/open-tunnel/issues/new')
  }

  const bannedIps = parseBannedIps(env.OPEN_TUNNEL_BANNED_IPS)
  if (!bannedIps.ok) return bannedIps

  return ok({
    kind: 'run',
    options: {
      publicUrl: publicUrl.value,
      port,
      host: values.host ?? DEFAULT_GATEWAY_HOST,
      tokens: tokens.value,
      open,
      abuseUrl,
      bannedIps: bannedIps.value,
    },
  })
}
