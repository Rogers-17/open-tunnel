import { pathOf } from './hosts.ts'

export function timestamp(date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export interface RequestLog {
  name: string
  method: string | undefined
  url: string | undefined
  /** 0 when no response was sent (visitor left early). */
  status: number
  started: number
  ip: string
}

/** One visitor request. Never includes query strings, headers or bodies. */
export function formatRequestLog(entry: RequestLog, now = Date.now()): string {
  const status = entry.status > 0 ? String(entry.status) : '-'
  return `${timestamp(new Date(now))} ${entry.name} ${entry.method ?? '-'} ${pathOf(entry.url)} ${status} ${now - entry.started}ms ${entry.ip}`
}
