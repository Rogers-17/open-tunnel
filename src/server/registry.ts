import type { Socket } from 'node:net'
import type { HostHeaderMode } from '../shared/headers.ts'
import { err, ok, type Result } from '../shared/result.ts'
import { newId, newSecret, safeEqual } from './auth.ts'

export class TunnelError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'TunnelError'
    this.status = status
  }
}

interface Waiter {
  resolve: (socket: Socket) => void
  reject: (error: TunnelError) => void
  timer: NodeJS.Timeout
}

export interface TunnelRecord {
  readonly id: string
  readonly name: string
  readonly secret: string
  /** `token-N` for token holders, `anon:<ip>` for anonymous tunnels. */
  readonly owner: string
  readonly port: number
  readonly hostHeader: HostHeaderMode
  readonly anonymous: boolean
  /** Visitor IP of whoever created the tunnel. */
  readonly creatorIp: string
  readonly createdAt: number
  /** Hard end of life (anonymous tunnels), as epoch milliseconds. */
  readonly expiresAt: number | undefined
  readonly idle: Socket[]
  readonly inUse: Set<Socket>
  readonly waiters: Waiter[]
  connected: number
  /** Bytes relayed in both directions. */
  bytes: number
  graceTimer: NodeJS.Timeout | undefined
  expiryTimer: NodeJS.Timeout | undefined
}

/**
 * Why a tunnel was removed. `closed` covers the developer stopping and the grace period ending;
 * the other reasons also cut requests that are still in flight.
 */
export type RemoveReason = 'closed' | 'expired' | 'traffic limit reached' | 'banned'

export interface RegistryOptions {
  maxTunnelsPerOwner: number
  maxIdleSockets: number
  maxActive: number
  gracePeriodMs: number
  onRemove?: (tunnel: TunnelRecord, reason: RemoveReason) => void
}

export interface CreateTunnel {
  name: string
  owner: string
  port: number
  hostHeader: HostHeaderMode
  anonymous?: boolean
  creatorIp?: string
  /** Remove the tunnel this long after creation, whatever it is doing. */
  ttlMs?: number
}

/** Live tunnels, their idle data sockets and visitors waiting for a socket. */
export class Registry {
  readonly #byName = new Map<string, TunnelRecord>()
  readonly #byId = new Map<string, TunnelRecord>()
  readonly #options: RegistryOptions

  constructor(options: RegistryOptions) {
    this.#options = options
  }

  get size(): number {
    return this.#byName.size
  }

  has(name: string): boolean {
    return this.#byName.has(name)
  }

  get(name: string): TunnelRecord | undefined {
    return this.#byName.get(name)
  }

  getById(id: string): TunnelRecord | undefined {
    return this.#byId.get(id)
  }

  /** True while this exact record is registered (not removed or replaced). */
  isLive(tunnel: TunnelRecord): boolean {
    return this.#byId.get(tunnel.id) === tunnel
  }

  list(): TunnelRecord[] {
    return [...this.#byId.values()]
  }

  countByOwner(owner: string): number {
    return this.list().filter(t => t.owner === owner).length
  }

  countAnonymous(): number {
    return this.list().filter(t => t.anonymous).length
  }

  /** Returns the tunnel when the secret matches, otherwise undefined. */
  authorize(tunnel: TunnelRecord, secret: string | undefined): boolean {
    return secret !== undefined && safeEqual(secret, tunnel.secret)
  }

  create(input: CreateTunnel): Result<TunnelRecord, TunnelError> {
    if (this.#byName.has(input.name)) {
      return err(new TunnelError(409, `Name "${input.name}" is in use. Try --name ${input.name}-2.`))
    }
    if (this.countByOwner(input.owner) >= this.#options.maxTunnelsPerOwner) {
      return err(new TunnelError(429, `Too many tunnels for this token (max ${this.#options.maxTunnelsPerOwner}). Stop one first.`))
    }
    const createdAt = Date.now()
    const tunnel: TunnelRecord = {
      id: newId(),
      name: input.name,
      secret: newSecret(),
      owner: input.owner,
      port: input.port,
      hostHeader: input.hostHeader,
      anonymous: input.anonymous ?? false,
      creatorIp: input.creatorIp ?? 'unknown',
      createdAt,
      expiresAt: input.ttlMs === undefined ? undefined : createdAt + input.ttlMs,
      idle: [],
      inUse: new Set(),
      waiters: [],
      connected: 0,
      bytes: 0,
      graceTimer: undefined,
      expiryTimer: undefined,
    }
    this.#byName.set(tunnel.name, tunnel)
    this.#byId.set(tunnel.id, tunnel)
    this.#startGrace(tunnel)
    if (input.ttlMs !== undefined) {
      tunnel.expiryTimer = setTimeout(() => this.remove(tunnel, 'expired'), input.ttlMs)
      tunnel.expiryTimer.unref()
    }
    return ok(tunnel)
  }

  canAcceptSocket(tunnel: TunnelRecord): boolean {
    return tunnel.idle.length < this.#options.maxIdleSockets
  }

  addSocket(tunnel: TunnelRecord, socket: Socket): void {
    tunnel.connected += 1
    this.#clearGrace(tunnel)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      const index = tunnel.idle.indexOf(socket)
      if (index !== -1) tunnel.idle.splice(index, 1)
      tunnel.inUse.delete(socket)
      tunnel.connected -= 1
      if (tunnel.connected === 0 && this.isLive(tunnel)) this.#startGrace(tunnel)
    })
    const waiter = tunnel.waiters.shift()
    if (waiter) {
      clearTimeout(waiter.timer)
      waiter.resolve(socket)
    } else {
      tunnel.idle.push(socket)
    }
  }

  /** An idle data socket for one visitor request, waiting up to waitMs for one to arrive. */
  take(tunnel: TunnelRecord, waitMs: number): Promise<Socket> {
    if (tunnel.inUse.size >= this.#options.maxActive) {
      return Promise.reject(new TunnelError(503, 'Tunnel busy: too many requests in flight. Try again shortly.'))
    }
    for (let socket = tunnel.idle.shift(); socket; socket = tunnel.idle.shift()) {
      if (!socket.destroyed) {
        tunnel.inUse.add(socket)
        return Promise.resolve(socket)
      }
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve: socket => {
          tunnel.inUse.add(socket)
          resolve(socket)
        },
        reject,
        timer: setTimeout(() => {
          const index = tunnel.waiters.indexOf(waiter)
          if (index !== -1) tunnel.waiters.splice(index, 1)
          reject(new TunnelError(503, "Tunnel busy: the developer's machine did not respond in time. Try again shortly."))
        }, waitMs),
      }
      tunnel.waiters.push(waiter)
    })
  }

  remove(tunnel: TunnelRecord, reason: RemoveReason = 'closed'): void {
    if (!this.isLive(tunnel)) return
    this.#byId.delete(tunnel.id)
    this.#byName.delete(tunnel.name)
    this.#clearGrace(tunnel)
    clearTimeout(tunnel.expiryTimer)
    tunnel.expiryTimer = undefined
    const message = reason === 'closed' ? 'Tunnel offline: the developer stopped sharing.' : `Tunnel closed: ${reason}.`
    for (const waiter of tunnel.waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new TunnelError(502, message))
    }
    for (const socket of tunnel.idle.splice(0)) socket.destroy()
    if (reason !== 'closed') for (const socket of tunnel.inUse) socket.destroy()
    this.#options.onRemove?.(tunnel, reason)
  }

  removeAll(): void {
    for (const tunnel of [...this.#byId.values()]) this.remove(tunnel)
  }

  #startGrace(tunnel: TunnelRecord): void {
    this.#clearGrace(tunnel)
    tunnel.graceTimer = setTimeout(() => this.remove(tunnel), this.#options.gracePeriodMs)
    tunnel.graceTimer.unref()
  }

  #clearGrace(tunnel: TunnelRecord): void {
    if (tunnel.graceTimer) clearTimeout(tunnel.graceTimer)
    tunnel.graceTimer = undefined
  }
}
