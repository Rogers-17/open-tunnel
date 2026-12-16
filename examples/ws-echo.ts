// Minimal WebSocket echo (RFC 6455) with no dependencies. For the demo app and tests only.
import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_PAYLOAD = 1 << 20

export interface Frame {
  opcode: number
  payload: Buffer
  /** Total bytes the frame used in the buffer. */
  size: number
}

export function readFrame(buffer: Buffer): Frame | undefined {
  if (buffer.length < 2) return undefined
  const opcode = buffer[0]! & 0x0f
  const masked = (buffer[1]! & 0x80) !== 0
  let length = buffer[1]! & 0x7f
  let offset = 2
  if (length === 126) {
    if (buffer.length < 4) return undefined
    length = buffer.readUInt16BE(2)
    offset = 4
  } else if (length === 127) {
    if (buffer.length < 10) return undefined
    length = Number(buffer.readBigUInt64BE(2))
    offset = 10
  }
  if (length > MAX_PAYLOAD) throw new Error('WebSocket frame too large')
  const maskLength = masked ? 4 : 0
  if (buffer.length < offset + maskLength + length) return undefined
  const payload = Buffer.from(buffer.subarray(offset + maskLength, offset + maskLength + length))
  if (masked) {
    const mask = buffer.subarray(offset, offset + 4)
    for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i % 4]!
  }
  return { opcode, payload, size: offset + maskLength + length }
}

export function encodeFrame(opcode: number, payload: Buffer, mask?: Buffer): Buffer {
  const lengthBytes = payload.length < 126 ? 0 : payload.length < 65536 ? 2 : 8
  const header = Buffer.alloc(2 + lengthBytes)
  header[0] = 0x80 | opcode
  const maskBit = mask ? 0x80 : 0
  if (lengthBytes === 0) header[1] = maskBit | payload.length
  else if (lengthBytes === 2) {
    header[1] = maskBit | 126
    header.writeUInt16BE(payload.length, 2)
  } else {
    header[1] = maskBit | 127
    header.writeBigUInt64BE(BigInt(payload.length), 2)
  }
  if (!mask) return Buffer.concat([header, payload])
  const body = Buffer.from(payload)
  for (let i = 0; i < body.length; i++) body[i] = body[i]! ^ mask[i % 4]!
  return Buffer.concat([header, mask, body])
}

/** Complete the handshake and echo every text/binary message back. */
export function handleEchoUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  socket.on('error', () => socket.destroy())
  // HTTP server sockets allow half-open connections: close our side when the peer closes theirs.
  socket.on('end', () => socket.end())
  const key = req.headers['sec-websocket-key']
  if (typeof key !== 'string') {
    socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
    return
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)

  let buffer = Buffer.from(head)
  const consume = (): void => {
    for (let frame = readFrame(buffer); frame; frame = readFrame(buffer)) {
      buffer = buffer.subarray(frame.size)
      if (frame.opcode === 0x8) {
        socket.end(encodeFrame(0x8, frame.payload.subarray(0, 2)))
        return
      }
      if (frame.opcode === 0x9) socket.write(encodeFrame(0xa, frame.payload))
      else if (frame.opcode === 0x1 || frame.opcode === 0x2) socket.write(encodeFrame(frame.opcode, frame.payload))
    }
  }
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    try {
      consume()
    } catch {
      socket.destroy()
    }
  })
  consume()
}
