import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

/** Constant-time string comparison (hashing first makes the lengths equal). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b))
}

export function bearerToken(req: IncomingMessage): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')
  return match?.[1]
}

export function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

export function newId(): string {
  return randomBytes(12).toString('base64url')
}

/** The client tokens the gateway accepts. Tokens are held only as SHA-256 digests. */
export class TokenSet {
  readonly #digests: Buffer[]

  constructor(tokens: readonly string[]) {
    this.#digests = tokens.map(digest)
  }

  get size(): number {
    return this.#digests.length
  }

  /** Returns a stable, non-secret owner id for a valid token, or undefined. */
  match(token: string | undefined): string | undefined {
    if (!token) return undefined
    const presented = digest(token)
    let owner: string | undefined
    this.#digests.forEach((known, index) => {
      if (timingSafeEqual(known, presented)) owner ??= `token-${index + 1}`
    })
    return owner
  }
}
