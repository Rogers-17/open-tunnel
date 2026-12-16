import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildForwardHeaders, hasCookie, withoutCookie } from '../src/shared/headers.ts'
import { ackCookie, continueTarget, escapeHtml, shouldWarn, warningPage } from '../src/server/warning.ts'

const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }

test('shouldWarn only catches browser page loads without the ack cookie', () => {
  assert.equal(shouldWarn('GET', HTML), true)
  assert.equal(shouldWarn('GET', { accept: 'TEXT/HTML' }), true)
  assert.equal(shouldWarn('POST', HTML), false)
  assert.equal(shouldWarn('HEAD', HTML), false)
  assert.equal(shouldWarn('GET', { accept: 'application/json' }), false)
  assert.equal(shouldWarn('GET', { accept: '*/*' }), false)
  assert.equal(shouldWarn('GET', {}), false)
  assert.equal(shouldWarn('GET', { ...HTML, cookie: 'a=1; open_tunnel_ack=1' }), false)
  assert.equal(shouldWarn('GET', { ...HTML, 'open-tunnel-skip-warning': '1' }), false)
  assert.equal(shouldWarn('GET', { ...HTML, cookie: 'xopen_tunnel_ack=1' }), true)
})

test('continueTarget allows same-site paths only', () => {
  const to = (value: string) => continueTarget(`/__open-tunnel/continue?to=${encodeURIComponent(value)}`)
  assert.equal(to('/'), '/')
  assert.equal(to('/hello?n=1&x=%20y'), '/hello?n=1&x=%20y')
  assert.equal(to('/a/b#frag'), '/a/b#frag')
  for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'evil.example', '/\r\nset-cookie: x=1', '/ space', '/é', '/__open-tunnel/continue', '']) {
    assert.equal(to(bad), '/', JSON.stringify(bad))
  }
  assert.equal(continueTarget('/__open-tunnel/continue'), '/')
  assert.equal(continueTarget(undefined), '/')
})

test('the ack cookie is HttpOnly and Secure only over https', () => {
  assert.match(ackCookie(true), /^open_tunnel_ack=1; Path=\/; Max-Age=3600; HttpOnly; SameSite=Lax; Secure$/)
  assert.doesNotMatch(ackCookie(false), /Secure/)
})

test('warningPage escapes everything it interpolates', () => {
  const page = warningPage('<b>x</b>.example', '/"><script>alert(1)</script>', 'https://example.com/abuse?a=1&b="2"')
  assert.doesNotMatch(page, /<script>/)
  assert.doesNotMatch(page, /<b>x<\/b>/)
  assert.match(page, /&#60;b&#62;x&#60;\/b&#62;\.example/)
  assert.match(page, /href="\/__open-tunnel\/continue\?to=%2F%22%3E%3Cscript%3E/)
  assert.match(page, /href="https:\/\/example\.com\/abuse\?a=1&#38;b=&#34;2&#34;"/)
  assert.equal(escapeHtml(`&<>"'`), '&#38;&#60;&#62;&#34;&#39;')
})

test('cookie helpers find and remove one cookie by exact name', () => {
  assert.equal(hasCookie('a=1; open_tunnel_ack=1', 'open_tunnel_ack'), true)
  assert.equal(hasCookie('open_tunnel_ack_x=1', 'open_tunnel_ack'), false)
  assert.equal(hasCookie(undefined, 'open_tunnel_ack'), false)
  assert.equal(withoutCookie('a=1; open_tunnel_ack=1; b=2', 'open_tunnel_ack'), 'a=1; b=2')
  assert.equal(withoutCookie('open_tunnel_ack=1', 'open_tunnel_ack'), undefined)
  assert.equal(withoutCookie(undefined, 'open_tunnel_ack'), undefined)
})

test('buildForwardHeaders drops the gateway cookie when asked', () => {
  const info = { publicHost: 'x.example', proto: 'https' as const, clientIp: '1.2.3.4', targetPort: 3000, hostHeader: 'rewrite' as const, upgrade: false }
  const kept = buildForwardHeaders({ cookie: 'a=1; open_tunnel_ack=1' }, { ...info, dropCookie: 'open_tunnel_ack' })
  assert.equal(kept.cookie, 'a=1')
  const none = buildForwardHeaders({ cookie: 'open_tunnel_ack=1' }, { ...info, dropCookie: 'open_tunnel_ack' })
  assert.equal(none.cookie, undefined)
  const untouched = buildForwardHeaders({ cookie: 'open_tunnel_ack=1' }, info)
  assert.equal(untouched.cookie, 'open_tunnel_ack=1')
})
