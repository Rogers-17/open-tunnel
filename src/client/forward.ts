import { connect, type Socket } from 'node:net'
import { LOCAL_CONNECT_TIMEOUT_MS } from '../shared/constants.ts'

export interface RequestInfo {
  method: string
  /** Path without query string. */
  path: string
}

/** Method and path from the first line of a raw HTTP request, for logging. */
export function parseRequestLine(chunk: Buffer): RequestInfo | undefined {
  const line = chunk.toString('latin1', 0, Math.min(chunk.length, 8192))
  const match = /^([A-Z]+) (\S+) HTTP\/1\.[01]\r?\n/.exec(line)
  if (!match?.[1] || !match[2]) return undefined
  return { method: match[1], path: match[2].split('?', 1)[0] || '/' }
}

function connectOnce(host: string, port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    const timer = setTimeout(() => socket.destroy(new Error('Timed out connecting to the local app.')), LOCAL_CONNECT_TIMEOUT_MS)
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.removeAllListeners('error')
      resolve(socket)
    })
    socket.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

function badGateway(port: number): string {
  const body = `open-tunnel: nothing is listening on localhost:${port}. Start your dev server and refresh.\n`
  return (
    'HTTP/1.1 502 Bad Gateway\r\n' +
    'content-type: text/plain; charset=utf-8\r\n' +
    `content-length: ${Buffer.byteLength(body)}\r\n` +
    'connection: close\r\n\r\n' +
    body
  )
}

/**
 * The developer's app on this machine. Tries 127.0.0.1, then ::1 (some dev servers bind
 * only IPv6 "localhost"), and remembers whichever worked. Never connects anywhere else.
 */
export class LocalTarget {
  readonly port: number
  #hosts = ['127.0.0.1', '::1']

  constructor(port: number) {
    this.port = port
  }

  async connect(): Promise<Socket> {
    let lastError: unknown
    for (const host of [...this.#hosts]) {
      try {
        const socket = await connectOnce(host, this.port)
        if (host !== this.#hosts[0]) this.#hosts = [host, ...this.#hosts.filter(h => h !== host)]
        return socket
      } catch (error) {
        lastError = error
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Could not connect to the local app.')
  }

  async isReachable(): Promise<boolean> {
    try {
      ;(await this.connect()).destroy()
      return true
    } catch {
      return false
    }
  }

  /** Pipe one data socket (already paused, first chunk read) to the local app. */
  pipe(data: Socket, firstChunk: Buffer): void {
    this.connect().then(
      local => {
        if (data.destroyed) {
          local.destroy()
          return
        }
        local.on('error', () => {
          local.destroy()
          data.destroy()
        })
        data.once('close', () => local.destroy())
        local.write(firstChunk)
        data.pipe(local)
        local.pipe(data)
      },
      () => {
        if (data.destroyed) return
        data.resume()
        data.end(badGateway(this.port))
      },
    )
  }
}
