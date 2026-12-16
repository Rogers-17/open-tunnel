interface Window {
  start: number
  count: number
}

const PRUNE_THRESHOLD = 10_000

/** In-memory fixed-window rate limiter keyed by visitor IP. */
export class RateLimiter {
  readonly #limit: number
  readonly #windowMs: number
  readonly #windows = new Map<string, Window>()

  constructor(limit: number, windowMs = 60_000) {
    this.#limit = limit
    this.#windowMs = windowMs
  }

  allow(key: string, now = Date.now()): boolean {
    const window = this.#windows.get(key)
    if (!window || now - window.start >= this.#windowMs) {
      this.#windows.set(key, { start: now, count: 1 })
      this.#prune(now)
      return 1 <= this.#limit
    }
    window.count += 1
    return window.count <= this.#limit
  }

  #prune(now: number): void {
    if (this.#windows.size < PRUNE_THRESHOLD) return
    for (const [key, window] of this.#windows) {
      if (now - window.start >= this.#windowMs) this.#windows.delete(key)
    }
  }
}
