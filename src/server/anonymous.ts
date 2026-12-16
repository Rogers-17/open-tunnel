import { isIP } from 'node:net'
import { err, ok, type Result } from '../shared/result.ts'
import { RateLimiter } from './ratelimit.ts'
import { TunnelError } from './registry.ts'

export interface AnonymousLimits {
  /** Lifetime of an anonymous tunnel from creation. */
  ttlMs: number
  /** Live anonymous tunnels one creator IP may hold. */
  maxPerIp: number
  /** Anonymous tunnels one creator IP may create per hour. */
  createsPerHour: number
  /** Live anonymous tunnels on the whole gateway. */
  maxTotal: number
  /** Traffic one anonymous tunnel may relay before it is closed. */
  maxBytes: number
}

const HOUR_MS = 60 * 60_000

/** The owner key anonymous tunnels are counted under. */
export function anonymousOwner(ip: string): string {
  return `anon:${ip}`
}

/** IPv4 or IPv6 in the same form visitorIp() produces, or undefined when invalid. */
export function normalizeBanIp(value: string | null | undefined): string | undefined {
  const ip = (value ?? '').trim().replace(/^::ffff:/i, '').toLowerCase()
  return isIP(ip) ? ip : undefined
}

/** Who may create anonymous tunnels, and how many. Bans live in memory. */
export class AnonymousPolicy {
  readonly limits: AnonymousLimits
  readonly #banned = new Set<string>()
  readonly #creates: RateLimiter

  constructor(limits: AnonymousLimits, bannedIps: readonly string[] = []) {
    this.limits = limits
    this.#creates = new RateLimiter(limits.createsPerHour, HOUR_MS)
    for (const ip of bannedIps) this.ban(ip)
  }

  /** Returns the normalized IP that was banned, or undefined when the value is not an IP. */
  ban(value: string): string | undefined {
    const ip = normalizeBanIp(value)
    if (ip) this.#banned.add(ip)
    return ip
  }

  unban(value: string): string | undefined {
    const ip = normalizeBanIp(value)
    if (ip) this.#banned.delete(ip)
    return ip
  }

  isBanned(ip: string): boolean {
    return this.#banned.has(normalizeBanIp(ip) ?? ip)
  }

  banned(): string[] {
    return [...this.#banned]
  }

  /**
   * Whether `ip` may create one more anonymous tunnel, given how many it and the whole gateway
   * already hold. Consumes one hourly slot only when every other check passes.
   */
  check(ip: string, liveForIp: number, liveTotal: number, now = Date.now()): Result<void, TunnelError> {
    if (this.isBanned(ip)) return err(new TunnelError(403, 'This address may not create tunnels on this gateway.'))
    if (liveTotal >= this.limits.maxTotal) return err(new TunnelError(503, 'The public gateway is full. Try again later.'))
    if (liveForIp >= this.limits.maxPerIp) {
      return err(new TunnelError(429, `Too many anonymous links from your address (max ${this.limits.maxPerIp} at once). Stop one first.`))
    }
    if (!this.#creates.allow(ip, now)) {
      return err(new TunnelError(429, `Too many new anonymous links from your address (max ${this.limits.createsPerHour} per hour). Try again later.`))
    }
    return ok(undefined)
  }
}
