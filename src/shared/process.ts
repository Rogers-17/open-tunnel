import { readFileSync } from 'node:fs'

/** Package version. Works from src/ (dev) and dist/ (published): both are two levels below package.json. */
export function packageVersion(): string {
  try {
    const raw: unknown = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    if (typeof raw === 'object' && raw !== null && 'version' in raw && typeof raw.version === 'string') return raw.version
  } catch {
    // fall through
  }
  return 'unknown'
}

/** Stop on Ctrl+C (and Ctrl+Break on Windows) or SIGTERM. A second signal forces exit. */
export function onShutdown(stop: () => Promise<void>): void {
  let stopping = false
  const handler = (): void => {
    if (stopping) process.exit(1)
    stopping = true
    stop().then(
      () => process.exit(0),
      () => process.exit(1),
    )
  }
  const signals: NodeJS.Signals[] = process.platform === 'win32' ? ['SIGINT', 'SIGBREAK'] : ['SIGINT', 'SIGTERM']
  for (const signal of signals) process.on(signal, handler)
}
