import { parseArgs } from 'node:util'
import { DEFAULT_CLIENT_SOCKETS, MAX_IDLE_SOCKETS_PER_TUNNEL } from '../shared/constants.ts'
import type { HostHeaderMode } from '../shared/headers.ts'
import { validateName } from '../shared/names.ts'
import { isValidPort } from '../shared/protocol.ts'
import { err, ok, type Result } from '../shared/result.ts'

export const CLIENT_USAGE = `Usage: open-tunnel <port> [options]

Share http://localhost:<port> at https://<name>.<your-gateway>.

Options:
  --name <name>            Subdomain to use (default: random, e.g. swift-otter-4821)
  --server <url>           Gateway URL (default: $OPEN_TUNNEL_SERVER)
  --token <token>          Client token (default: $OPEN_TUNNEL_TOKEN; prefer the env var).
                           Without one, an open gateway gives you a temporary random link.
  --host-header <mode>     rewrite (default): send Host: localhost:<port> to your app
                           preserve: send the public host instead
  --sockets <n>            Idle connections to keep open (1-${MAX_IDLE_SOCKETS_PER_TUNNEL}, default ${DEFAULT_CLIENT_SOCKETS})
  --quiet                  Do not print one line per request
  -h, --help               Show this help
  -v, --version            Show the version

Examples:
  open-tunnel 5173 --name myapp
  open-tunnel 5173 --server https://tunnel.example.com      (no token: anonymous link)`

export interface ClientOptions {
  port: number
  name: string | undefined
  server: URL
  token: string | undefined
  hostHeader: HostHeaderMode
  sockets: number
  quiet: boolean
}

export type ClientCommand = { kind: 'help' } | { kind: 'version' } | { kind: 'run'; options: ClientOptions }

type Env = Readonly<Record<string, string | undefined>>

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.startsWith('127.') || hostname === '[::1]'
}

/** Gateway URL: https, or http only for a gateway on this machine (local testing). */
export function parseServerUrl(value: string): Result<URL> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return err(`"${value}" is not a valid URL. Example: https://tunnel.example.com`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return err('The gateway URL must start with https://')
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) {
    return err('Refusing plain http:// for a remote gateway. Use https:// (http:// is only allowed for localhost testing).')
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    return err('The gateway URL must not include a path, query or credentials. Example: https://tunnel.example.com')
  }
  return ok(url)
}

function parsePositiveInt(value: string): number {
  return /^\d+$/.test(value) ? Number(value) : NaN
}

export function parseClientArgs(argv: readonly string[], env: Env): Result<ClientCommand> {
  let parsed
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        name: { type: 'string' },
        server: { type: 'string' },
        token: { type: 'string' },
        'host-header': { type: 'string' },
        sockets: { type: 'string' },
        quiet: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    })
  } catch (error) {
    return err(error instanceof Error ? error.message : String(error))
  }
  const { values, positionals } = parsed
  if (values.help) return ok({ kind: 'help' })
  if (values.version) return ok({ kind: 'version' })

  if (positionals.length !== 1) return err('Pass exactly one port, for example: open-tunnel 5173')
  const port = parsePositiveInt(positionals[0] ?? '')
  if (!isValidPort(port)) return err(`"${positionals[0]}" is not a valid port (1-65535).`)

  let name: string | undefined
  if (values.name !== undefined) {
    const valid = validateName(values.name)
    if (!valid.ok) return valid
    name = valid.value
  }

  const serverValue = values.server ?? env.OPEN_TUNNEL_SERVER
  if (!serverValue) return err('Missing gateway URL. Set OPEN_TUNNEL_SERVER or pass --server https://tunnel.example.com')
  const server = parseServerUrl(serverValue)
  if (!server.ok) return server

  const token = (values.token ?? env.OPEN_TUNNEL_TOKEN)?.trim() || undefined

  const hostHeader = values['host-header'] ?? 'rewrite'
  if (hostHeader !== 'rewrite' && hostHeader !== 'preserve') return err('--host-header must be "rewrite" or "preserve".')

  const sockets = values.sockets === undefined ? DEFAULT_CLIENT_SOCKETS : parsePositiveInt(values.sockets)
  if (!Number.isInteger(sockets) || sockets < 1 || sockets > MAX_IDLE_SOCKETS_PER_TUNNEL) {
    return err(`--sockets must be a whole number from 1 to ${MAX_IDLE_SOCKETS_PER_TUNNEL}.`)
  }

  return ok({
    kind: 'run',
    options: { port, name, server: server.value, token, hostHeader, sockets, quiet: values.quiet ?? false },
  })
}
