#!/usr/bin/env node
import { onShutdown, packageVersion } from '../shared/process.ts'
import { CLIENT_USAGE, parseClientArgs, type ClientOptions } from './args.ts'
import { LocalTarget } from './forward.ts'
import { openTunnel, type Tunnel, type TunnelEvent } from './tunnel.ts'

function clock(): string {
  return new Date().toTimeString().slice(0, 8)
}

/** Whole minutes from now until `date`, at least 1. */
function minutesUntil(date: Date): number {
  return Math.max(1, Math.round((date.getTime() - Date.now()) / 60_000))
}

function anonymousLine(tunnel: Tunnel): string {
  if (!tunnel.anonymous || !tunnel.expiresAt) return ''
  const at = tunnel.expiresAt.toTimeString().slice(0, 5)
  return `  Anonymous link: expires at ${at} (${minutesUntil(tunnel.expiresAt)} min). Visitors see a warning page first.\n`
}

function printBanner(options: ClientOptions, tunnel: Tunnel): void {
  console.log(`
open-tunnel  sharing localhost:${options.port}

  ${tunnel.url}

${anonymousLine(tunnel)}  ⚠ Anyone with this link can open your app. Dev servers may expose source
    files and any env values bundled into the page.
  Press Ctrl+C to stop sharing.
`)
}

function printEvent(event: TunnelEvent, lifetimeMinutes: number): void {
  switch (event.type) {
    case 'disconnected':
      console.warn(`${clock()}  Connection to the gateway lost (${event.reason}). Reconnecting…`)
      break
    case 'reconnected':
      console.log(`${clock()}  Reconnected.`)
      break
    case 'url-changed':
      console.warn(`${clock()}  Your previous name was taken while you were offline. New URL: ${event.url}`)
      break
    case 'fatal':
      console.error(`${clock()}  ${event.message}`)
      process.exit(1)
      break
    case 'expired':
      console.log(`${clock()}  This anonymous link expired after ${lifetimeMinutes} minutes. Run open-tunnel again for a new link,
          or ask the gateway owner for a token for a permanent name.`)
      process.exit(0)
  }
}

async function main(): Promise<void> {
  const parsed = parseClientArgs(process.argv.slice(2), process.env)
  if (!parsed.ok) {
    console.error(`${parsed.error}\n\n${CLIENT_USAGE}`)
    process.exitCode = 1
    return
  }
  const command = parsed.value
  if (command.kind === 'help') return console.log(CLIENT_USAGE)
  if (command.kind === 'version') return console.log(packageVersion())

  const options = command.options
  if (!(await new LocalTarget(options.port).isReachable())) {
    console.warn(`Nothing is listening on localhost:${options.port} yet. Visitors will see 502 until it starts.`)
  }

  let tunnel: Tunnel
  let lifetimeMinutes = 0
  try {
    tunnel = await openTunnel({
      server: options.server,
      token: options.token,
      port: options.port,
      name: options.name,
      hostHeader: options.hostHeader,
      sockets: options.sockets,
      onRequest: options.quiet ? undefined : request => console.log(`${clock()}  ${request.method} ${request.path}`),
      onEvent: event => printEvent(event, lifetimeMinutes),
    })
  } catch (error) {
    console.error(`Could not start sharing: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
    return
  }

  if (tunnel.expiresAt) lifetimeMinutes = minutesUntil(tunnel.expiresAt)
  printBanner(options, tunnel)
  onShutdown(async () => {
    await tunnel.close()
    console.log('Stopped sharing.')
  })
}

void main()
