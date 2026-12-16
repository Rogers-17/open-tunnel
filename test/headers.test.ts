import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildForwardHeaders, serializeRequestHead, stripHopByHop, type ForwardInfo } from '../src/shared/headers.ts'

const info: ForwardInfo = {
  publicHost: 'myapp.tunnel.example.com',
  proto: 'https',
  clientIp: '203.0.113.7',
  targetPort: 5173,
  hostHeader: 'rewrite',
  upgrade: false,
}

test('stripHopByHop removes hop-by-hop headers and those listed in Connection', () => {
  const out = stripHopByHop({
    connection: 'keep-alive, x-secret-hop',
    'keep-alive': 'timeout=5',
    'transfer-encoding': 'chunked',
    'x-secret-hop': '1',
    'content-type': 'text/plain',
    'set-cookie': ['a=1', 'b=2'],
  })
  assert.deepEqual(out, { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'] })
})

test('buildForwardHeaders rewrites Host and overwrites spoofed forwarding headers', () => {
  const out = buildForwardHeaders(
    { host: 'myapp.tunnel.example.com', 'x-forwarded-for': '1.2.3.4', forwarded: 'for=1.2.3.4', accept: '*/*' },
    info,
  )
  assert.equal(out.host, 'localhost:5173')
  assert.equal(out['x-forwarded-host'], 'myapp.tunnel.example.com')
  assert.equal(out['x-forwarded-proto'], 'https')
  assert.equal(out['x-forwarded-for'], '203.0.113.7')
  assert.equal(out.forwarded, undefined)
  assert.equal(out.connection, 'close')
  assert.equal(out.accept, '*/*')
})

test('buildForwardHeaders can preserve the public Host', () => {
  const out = buildForwardHeaders({ host: 'myapp.tunnel.example.com' }, { ...info, hostHeader: 'preserve' })
  assert.equal(out.host, 'myapp.tunnel.example.com')
})

test('buildForwardHeaders keeps Upgrade for upgrade requests', () => {
  const out = buildForwardHeaders({ connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': 'k' }, { ...info, upgrade: true })
  assert.equal(out.connection, 'Upgrade')
  assert.equal(out.upgrade, 'websocket')
  assert.equal(out['sec-websocket-key'], 'k')
})

test('serializeRequestHead writes one line per header value', () => {
  const head = serializeRequestHead('GET', '/ws?x=1', { host: 'localhost:3000', cookie: ['a=1', 'b=2'] })
  assert.equal(head, 'GET /ws?x=1 HTTP/1.1\r\nhost: localhost:3000\r\ncookie: a=1\r\ncookie: b=2\r\n\r\n')
})
