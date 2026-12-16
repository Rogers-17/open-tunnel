import { request as httpRequest, type OutgoingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'

export interface JsonResponse {
  status: number
  body: unknown
}

export interface JsonRequest {
  method: string
  headers: OutgoingHttpHeaders
  body?: string
  timeoutMs: number
}

/** http.request or https.request, matching the URL. */
export function requestFor(url: URL): typeof httpRequest {
  return url.protocol === 'https:' ? httpsRequest : httpRequest
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return { error: text.trim() }
  }
}

/** Small JSON request helper for the gateway API. Rejects only on network errors and timeouts. */
export function requestJson(url: URL, init: JsonRequest): Promise<JsonResponse> {
  return new Promise((resolve, reject) => {
    const req = requestFor(url)(url, { method: init.method, headers: init.headers }, res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => {
        clearTimeout(timer)
        resolve({ status: res.statusCode ?? 0, body: parseBody(Buffer.concat(chunks).toString('utf8')) })
      })
      res.on('error', reject)
    })
    const timer = setTimeout(() => {
      req.destroy(new Error(`The gateway did not answer within ${init.timeoutMs / 1000}s.`))
    }, init.timeoutMs)
    req.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    req.end(init.body)
  })
}

/** A readable explanation of a network error talking to the gateway. */
export function describeNetworkError(error: unknown, server: URL): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ECONNREFUSED') return `Could not reach the gateway at ${server.origin} (connection refused). Is open-tunnel-server running?`
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not find the gateway host "${server.hostname}". Check OPEN_TUNNEL_SERVER and your DNS records.`
  if (code === 'ECONNRESET') return `The gateway at ${server.origin} closed the connection.`
  if (typeof code === 'string' && (code.startsWith('ERR_TLS') || code.includes('CERT'))) {
    return `TLS problem talking to ${server.origin} (${code}). Check the gateway's HTTPS certificate.`
  }
  return error instanceof Error ? error.message : String(error)
}
