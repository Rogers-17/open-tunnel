#!/usr/bin/env node
import { ANON_TTL_MS } from '../shared/constants.ts'
import { onShutdown, packageVersion } from '../shared/process.ts'
import { parseServerArgs, SERVER_USAGE } from './args.ts'
import { createGateway } from './gateway.ts'
import { isLoopback } from './hosts.ts'

async function main(): Promise<void> {
  const parsed = parseServerArgs(process.argv.slice(2), process.env)
  if (!parsed.ok) {
    console.error(`${parsed.error}\n\n${SERVER_USAGE}`)
    process.exitCode = 1
    return
  }
  const command = parsed.value
  if (command.kind === 'help') return console.log(SERVER_USAGE)
  if (command.kind === 'version') return console.log(packageVersion())

  const { publicUrl, port, host, tokens, open, abuseUrl, bannedIps } = command.options
  const gateway = createGateway({ publicUrl, port, host, tokens, open, bannedIps, ...(abuseUrl ? { abuseUrl } : {}) })
  try {
    await gateway.listen()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    const hint = code === 'EADDRINUSE' ? ` Port ${port} is in use. Stop the other process or pass --port.` : ''
    console.error(`Could not start the gateway: ${error instanceof Error ? error.message : String(error)}.${hint}`)
    process.exitCode = 1
    return
  }

  const display = host.includes(':') ? `[${host}]` : host
  console.log(`open-tunnel-server ${packageVersion()} listening on http://${display}:${port}
  public URL: ${publicUrl.origin}
  tunnels:    ${publicUrl.protocol}//<name>.${publicUrl.host}
  tokens:     ${tokens.length} configured
  mode:       ${open ? `open (anonymous tunnels: random names, ${ANON_TTL_MS / 60_000} min, warning page)` : 'token only'}${
    abuseUrl ? `\n  abuse URL:  ${abuseUrl}` : ''
  }${bannedIps.length > 0 ? `\n  banned:     ${bannedIps.length} address(es)` : ''}
`)
  if (!isLoopback(host) && host !== 'localhost') {
    console.warn(`Warning: listening on ${host}, not loopback. Keep port ${port} closed to the internet and let Caddy handle public traffic.\n`)
  }
  onShutdown(async () => {
    await gateway.close()
    console.log('Gateway stopped.')
  })
}

void main()
