import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AnonymousPolicy, anonymousOwner, normalizeBanIp } from '../src/server/anonymous.ts'
import { Registry, type RemoveReason } from '../src/server/registry.ts'
import { parseRegisterResponse } from '../src/shared/protocol.ts'
import { sleep } from './helpers.ts'

const limits = { ttlMs: 60_000, maxPerIp: 2, createsPerHour: 3, maxTotal: 5, maxBytes: 1000 }

test('AnonymousPolicy checks bans, then the gateway cap, then per-IP limits', () => {
  const policy = new AnonymousPolicy(limits, ['203.0.113.9'])
  const status = (ip: string, forIp: number, total: number) => {
    const result = policy.check(ip, forIp, total, 0)
    return result.ok ? 'ok' : result.error.status
  }
  assert.equal(status('203.0.113.9', 0, 0), 403)
  assert.equal(status('198.51.100.1', 0, 5), 503)
  assert.equal(status('198.51.100.1', 2, 2), 429)
  assert.equal(status('198.51.100.1', 0, 0), 'ok')
  assert.equal(status('198.51.100.1', 0, 0), 'ok')
  assert.equal(status('198.51.100.1', 0, 0), 'ok')
  assert.equal(status('198.51.100.1', 0, 0), 429, 'hourly create limit')
  assert.equal(status('198.51.100.2', 0, 0), 'ok', 'limits are per IP')
})

test('bans normalize addresses and can be lifted', () => {
  const policy = new AnonymousPolicy(limits)
  assert.equal(policy.ban('::ffff:198.51.100.7'), '198.51.100.7')
  assert.equal(policy.isBanned('198.51.100.7'), true)
  assert.equal(policy.ban('not-an-ip'), undefined)
  assert.deepEqual(policy.banned(), ['198.51.100.7'])
  assert.equal(policy.unban('198.51.100.7'), '198.51.100.7')
  assert.equal(policy.isBanned('198.51.100.7'), false)
  assert.equal(normalizeBanIp(' 2001:DB8::1 '), '2001:db8::1')
  assert.equal(anonymousOwner('1.2.3.4'), 'anon:1.2.3.4')
})

test('anonymous tunnels expire at their deadline with reason "expired"', async () => {
  const removed: [string, RemoveReason][] = []
  const registry = new Registry({
    maxTunnelsPerOwner: 5,
    maxIdleSockets: 2,
    maxActive: 10,
    gracePeriodMs: 60_000,
    onRemove: (tunnel, reason) => removed.push([tunnel.name, reason]),
  })
  const created = registry.create({ name: 'brief', owner: 'anon:1.2.3.4', port: 3000, hostHeader: 'rewrite', anonymous: true, creatorIp: '1.2.3.4', ttlMs: 40 })
  assert.ok(created.ok)
  assert.equal(created.value.anonymous, true)
  assert.ok(created.value.expiresAt !== undefined && created.value.expiresAt > Date.now())
  assert.equal(registry.countAnonymous(), 1)
  assert.equal(registry.countByOwner('anon:1.2.3.4'), 1)
  await sleep(90)
  assert.equal(registry.has('brief'), false)
  assert.deepEqual(removed, [['brief', 'expired']])
})

test('register responses accept the optional anonymous fields', () => {
  const base = { id: 'i', name: 'n', url: 'u', secret: 's', maxSockets: 2 }
  const anonymous = parseRegisterResponse({ ...base, anonymous: true, expiresAt: '2026-12-16T17:42:00.000Z' })
  assert.ok(anonymous.ok)
  assert.equal(anonymous.value.anonymous, true)
  assert.equal(anonymous.value.expiresAt, '2026-12-16T17:42:00.000Z')
  const plain = parseRegisterResponse(base)
  assert.ok(plain.ok)
  assert.equal(plain.value.anonymous, undefined)
  assert.equal(parseRegisterResponse({ ...base, anonymous: 'yes' }).ok, false)
  assert.equal(parseRegisterResponse({ ...base, expiresAt: 'soon' }).ok, false)
})
