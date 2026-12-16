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
  readonly owner: string
  readonly port: number
  readonly hostHeader: HostHeaderMode
  readonly idle: Socket[]
  readonly inUse: Set<Socket>
  readonly waiters: Waiter[]
  connected: number
  graceTimer: NodeJS.Timeout | undefined
}

export interface RegistryOptions {
  maxTunnelsPerOwner: number
  maxIdleSockets: number
  maxActive: number
  gracePeriodMs: number
  onRemove?: (tunnel: TunnelRecord) => void
}

export interface CreateTunnel {
  name: string
  owner: string
  port: number
  hostHeader: HostHeaderMode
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

  /** Returns the tunnel when the secret matches, otherwise undefined. */
  authorize(tunnel: TunnelRecord, secret: string | undefined): boolean {
    return secret !== undefined && safeEqual(secret, tunnel.secret)
  }

  create(input: CreateTunnel): Result<TunnelRecord, TunnelError> {
    if (this.#byName.has(input.name)) {
      return err(new TunnelError(409, `Name "${input.name}" is in use. Try --name ${input.name}-2.`))
    }
    const owned = [...this.#byName.values()].filter(t => t.owner === input.owner).length
    if (owned >= this.#options.maxTunnelsPerOwner) {
      return err(new TunnelError(429, `Too many tunnels for this token (max ${this.#options.maxTunnelsPerOwner}). Stop one first.`))
    }
    const tunnel: TunnelRecord = {
      ...input,
      id: newId(),
      secret: newSecret(),
      idle: [],
      inUse: new Set(),
      waiters: [],
      connected: 0,
      graceTimer: undefined,
    }
    this.#byName.set(tunnel.name, tunnel)
    this.#byId.set(tunnel.id, tunnel)
    this.#startGrace(tunnel)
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
      if (tunnel.connected === 0 && this.#byId.get(tunnel.id) === tunnel) this.#startGrace(tunnel)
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

  remove(tunnel: TunnelRecord): void {
    if (this.#byId.get(tunnel.id) !== tunnel) return
    this.#byId.delete(tunnel.id)
    this.#byName.delete(tunnel.name)
    this.#clearGrace(tunnel)
    for (const waiter of tunnel.waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new TunnelError(502, 'Tunnel offline: the developer stopped sharing.'))
    }
    for (const socket of tunnel.idle.splice(0)) socket.destroy()
    this.#options.onRemove?.(tunnel)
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
