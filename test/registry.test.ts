import assert from 'node:assert/strict'
import { Socket } from 'node:net'
import { test } from 'node:test'
import { RateLimiter } from '../src/server/ratelimit.ts'
import { Registry, TunnelError } from '../src/server/registry.ts'
import { sleep } from './helpers.ts'

function registry(overrides: Partial<ConstructorParameters<typeof Registry>[0]> = {}): Registry {
  return new Registry({ maxTunnelsPerOwner: 2, maxIdleSockets: 2, maxActive: 10, gracePeriodMs: 60_000, ...overrides })
}

const input = { name: 'myapp', owner: 'token-1', port: 3000, hostHeader: 'rewrite' as const }

test('create enforces unique names and per-token limits', () => {
  const r = registry()
  const first = r.create(input)
  assert.ok(first.ok)
  assert.equal(first.value.secret.length, 43)

  const duplicate = r.create(input)
  assert.ok(!duplicate.ok)
  assert.equal(duplicate.error.status, 409)

  assert.ok(r.create({ ...input, name: 'second' }).ok)
  const third = r.create({ ...input, name: 'third' })
  assert.ok(!third.ok)
  assert.equal(third.error.status, 429)
  assert.ok(r.create({ ...input, name: 'third', owner: 'token-2' }).ok)
  r.removeAll()
})

test('authorize compares secrets', () => {
  const r = registry()
  const created = r.create(input)
  assert.ok(created.ok)
  assert.equal(r.authorize(created.value, created.value.secret), true)
  assert.equal(r.authorize(created.value, 'wrong'), false)
  assert.equal(r.authorize(created.value, undefined), false)
  r.removeAll()
})

test('take returns idle sockets and waits for new ones', async () => {
  const r = registry()
  const created = r.create(input)
  assert.ok(created.ok)
  const tunnel = created.value
  const a = new Socket()
  r.addSocket(tunnel, a)
  assert.equal(await r.take(tunnel, 100), a)

  const waiting = r.take(tunnel, 1000)
  const b = new Socket()
  r.addSocket(tunnel, b)
  assert.equal(await waiting, b)
  assert.equal(tunnel.inUse.size, 2)
  a.destroy()
  b.destroy()
  r.removeAll()
})

test('take times out with 503 and removal rejects waiters with 502', async () => {
  const r = registry()
  const created = r.create(input)
  assert.ok(created.ok)
  await assert.rejects(r.take(created.value, 20), (error: TunnelError) => error.status === 503)
  const waiting = r.take(created.value, 5000)
  r.remove(created.value)
  await assert.rejects(waiting, (error: TunnelError) => error.status === 502)
  assert.equal(r.has('myapp'), false)
})

test('tunnels expire after the grace period with no connections', async () => {
  const removed: string[] = []
  const r = registry({ gracePeriodMs: 30, onRemove: tunnel => removed.push(tunnel.name) })
  const created = r.create(input)
  assert.ok(created.ok)
  const socket = new Socket()
  r.addSocket(created.value, socket)
  await sleep(60)
  assert.equal(r.has('myapp'), true, 'a connected tunnel stays')
  socket.destroy()
  await sleep(80)
  assert.equal(r.has('myapp'), false)
  assert.deepEqual(removed, ['myapp'])
})

test('canAcceptSocket caps idle sockets', () => {
  const r = registry()
  const created = r.create(input)
  assert.ok(created.ok)
  const sockets = [new Socket(), new Socket()]
  for (const socket of sockets) r.addSocket(created.value, socket)
  assert.equal(r.canAcceptSocket(created.value), false)
  r.removeAll()
})

test('RateLimiter allows limit requests per window', () => {
  const limiter = new RateLimiter(2, 1000)
  assert.equal(limiter.allow('ip', 0), true)
  assert.equal(limiter.allow('ip', 10), true)
  assert.equal(limiter.allow('ip', 20), false)
  assert.equal(limiter.allow('other', 20), true)
  assert.equal(limiter.allow('ip', 1000), true)
})
