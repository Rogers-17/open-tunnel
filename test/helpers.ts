import { once } from 'node:events'
import { request, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { encodeFrame, readFrame } from '../examples/ws-echo.ts'

export async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

export interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
}

export interface Send {
  method?: string
  path?: string
  headers?: Record<string, string>
  body?: Buffer | string
}

/** An HTTP request to 127.0.0.1:<port> with an explicit Host header (no *.localhost DNS needed). */
export function send(port: number, host: string, options: Send = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path ?? '/', headers: { host, ...options.headers }, agent: false },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end(options.body)
  })
}

export interface UpgradeReply {
  status: number
  socket?: Socket
  head?: Buffer
}

/** Send an upgrade request and report whether it was accepted. */
export function upgrade(port: number, host: string, path: string, headers: Record<string, string>): Promise<UpgradeReply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host, connection: 'Upgrade', ...headers }, agent: false })
    req.on('upgrade', (res, socket, head) => resolve({ status: res.statusCode ?? 0, socket, head }))
    req.on('response', res => {
      res.resume()
      resolve({ status: res.statusCode ?? 0 })
    })
    req.on('error', reject)
    req.end()
  })
}

/** Open a WebSocket through host, send one text message and return the echoed text. */
export async function websocketEcho(port: number, host: string, message: string): Promise<string> {
  const reply = await upgrade(port, host, '/ws', {
    upgrade: 'websocket',
    'sec-websocket-key': Buffer.from('open-tunnel-test').toString('base64'),
    'sec-websocket-version': '13',
  })
  if (reply.status !== 101 || !reply.socket) throw new Error(`WebSocket upgrade failed with ${reply.status}`)
  const socket = reply.socket
  return new Promise((resolve, reject) => {
    let buffer = Buffer.from(reply.head ?? Buffer.alloc(0))
    const check = (): void => {
      const frame = readFrame(buffer)
      if (!frame) return
      socket.destroy()
      resolve(frame.payload.toString('utf8'))
    }
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      check()
    })
    socket.on('error', reject)
    socket.write(encodeFrame(0x1, Buffer.from(message), Buffer.from([1, 2, 3, 4])))
    check()
  })
}

export async function waitFor<T>(attempt: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await attempt().catch(() => undefined)
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
