import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifyHost, isOriginForm, pathOf, visitorIp } from '../src/server/hosts.ts'
import { formatRequestLog } from '../src/server/log.ts'

const apex = 'tunnel.example.com'

test('classifyHost routes the apex and single-label subdomains', () => {
  assert.deepEqual(classifyHost('tunnel.example.com', apex), { kind: 'apex' })
  assert.deepEqual(classifyHost('TUNNEL.example.com:443', apex), { kind: 'apex' })
  assert.deepEqual(classifyHost('myapp.tunnel.example.com', apex), { kind: 'tunnel', name: 'myapp' })
  assert.deepEqual(classifyHost('MyApp.tunnel.example.com:8443', apex), { kind: 'tunnel', name: 'myapp' })
  assert.deepEqual(classifyHost('myapp.localhost:8080', 'localhost'), { kind: 'tunnel', name: 'myapp' })
})

test('classifyHost rejects everything else', () => {
  for (const host of ['a.b.tunnel.example.com', 'example.com', 'eviltunnel.example.com', '[::1]:8080', '127.0.0.1', '', undefined]) {
    assert.deepEqual(classifyHost(host, apex), { kind: 'unknown' }, String(host))
  }
})

test('visitorIp trusts X-Forwarded-For only from loopback, and only its last entry', () => {
  assert.equal(visitorIp('203.0.113.9', '1.1.1.1'), '203.0.113.9')
  assert.equal(visitorIp('127.0.0.1', '6.6.6.6, 203.0.113.7'), '203.0.113.7')
  assert.equal(visitorIp('::ffff:127.0.0.1', undefined), '127.0.0.1')
  assert.equal(visitorIp(undefined, undefined), 'unknown')
})

test('isOriginForm accepts only origin-form targets', () => {
  assert.equal(isOriginForm('/a?b'), true)
  assert.equal(isOriginForm('//example.org'), false)
  assert.equal(isOriginForm('http://example.org/'), false)
  assert.equal(isOriginForm('*'), false)
})

test('request logs drop the query string', () => {
  assert.equal(pathOf('/login?token=secret'), '/login')
  const line = formatRequestLog({ name: 'myapp', method: 'GET', url: '/login?token=secret', status: 200, started: 1000, ip: '203.0.113.7' }, 1018)
  assert.match(line, /myapp GET \/login 200 18ms 203\.0\.113\.7$/)
  assert.doesNotMatch(line, /secret/)
})
