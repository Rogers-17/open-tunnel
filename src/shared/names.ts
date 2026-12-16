import { randomInt } from 'node:crypto'
import { err, ok, type Result } from './result.ts'

/** One DNS label: lowercase letters, digits and inner hyphens, 1-63 chars. */
const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'www', 'api', 'admin', 'tunnel', 'mail', 'ftp', 'dashboard', 'status', 'gateway', 'localhost',
])

const ADJECTIVES = [
  'brave', 'calm', 'eager', 'fancy', 'gentle', 'happy', 'jolly', 'kind', 'lively', 'merry',
  'nimble', 'proud', 'quick', 'shiny', 'sunny', 'swift', 'tidy', 'vivid', 'witty', 'zesty',
]
const NOUNS = [
  'otter', 'falcon', 'maple', 'river', 'comet', 'pebble', 'cedar', 'harbor', 'meadow', 'canyon',
  'ember', 'lagoon', 'summit', 'willow', 'breeze', 'coral', 'dune', 'fjord', 'glacier', 'orchid',
]

export function validateName(input: string): Result<string> {
  const name = input.trim().toLowerCase()
  if (!NAME_PATTERN.test(name)) {
    const shown = input.length > 70 ? input.slice(0, 70) + '…' : input
    return err(`Invalid name "${shown}". Use 1-63 lowercase letters, digits or hyphens, not starting or ending with a hyphen.`)
  }
  if (RESERVED_NAMES.has(name)) return err(`The name "${name}" is reserved. Pick another --name.`)
  return ok(name)
}

function pick(words: readonly string[]): string {
  return words[randomInt(words.length)] ?? 'tunnel'
}

/** A random, readable, valid name such as "swift-otter-4821". */
export function randomName(): string {
  return `${pick(ADJECTIVES)}-${pick(NOUNS)}-${randomInt(1000, 10_000)}`
}
