// Open gateway (anonymous tunnels) end to end on loopback.
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { test } from 'node:test'
import { handleEchoUpgrade } from '../examples/ws-echo.ts'
import { createGateway, type Gateway, type GatewayOptions } from '../src/server/gateway.ts'
import { openTunnel, type TunnelEvent } from '../src/client/tunnel.ts'
import { listen, send, waitFor, websocketEcho } from './helpers.ts'

const TOKEN = 'test-token-0123456789abcdef0123456789'
const ABUSE = 'https://example.com/report'
const HTML = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }

function createApp(): Server {
  const app = createServer((req, res) => {
    res.writeHead(201, { 'x-path': req.url ?? '', 'x-cookie': req.headers.cookie ?? '(none)' })
    req.pipe(res)
  })
  app.on('upgrade', (req, socket, head) => handleEchoUpgrade(req, socket, head))
  return app
}

async function startGateway(overrides: Partial<GatewayOptions> = {}): Promise<{ gateway: Gateway; port: number }> {
  const gateway = createGateway({ publicUrl: 'http://localhost:0', tokens: [TOKEN], open: true, abuseUrl: ABUSE, port: 0, log: () => {}, ...overrides })
  const url = await gateway.listen()
  return { gateway, port: Number(url.port) }
}

/** Register without a token, as if from `ip` (Caddy's X-Forwarded-For from a loopback peer is trusted). */
async function registerAnonymous(port: number, ip: string, body: Record<string, unknown> = { port: 3000 }): Promise<number> {
  const reply = await send(port, `localhost:${port}`, {
    method: 'POST',
    path: '/api/tunnels',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  })
  return reply.status
}

const admin = (port: number, path: string, method = 'GET', headers: Record<string, string> = {}) =>
  send(port, `127.0.0.1:${port}`, { method, path, headers })

test('anonymous tunnels on an open gateway', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway()
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, port: appPort, sockets: 2 })
  const owned = await openTunnel({ server: `http://localhost:${port}`, token: TOKEN, port: appPort, name: 'owned', sockets: 1 })
  t.after(async () => {
    await tunnel.close()
    await owned.close()
    await gateway.close()
    app.close()
  })
  const host = `${tunnel.name}.localhost:${port}`

  await t.test('gets a random name and a deadline', () => {
    assert.equal(tunnel.anonymous, true)
    assert.match(tunnel.name, /^[a-z]+-[a-z]+-\d{4}$/)
    const minutes = ((tunnel.expiresAt?.getTime() ?? 0) - Date.now()) / 60_000
    assert.ok(minutes > 59 && minutes <= 60, `expires in ${minutes} min`)
    assert.equal(owned.anonymous, false)
    assert.equal(owned.expiresAt, undefined)
  })

  await t.test('browsers see the warning page first', async () => {
    const reply = await send(port, host, { path: '/page?x=1', headers: HTML })
    assert.equal(reply.status, 200)
    assert.match(String(reply.headers['content-type']), /^text\/html/)
    assert.match(String(reply.headers['content-security-policy']), /default-src 'none'/)
    assert.equal(reply.headers['x-frame-options'], 'DENY')
    assert.equal(reply.headers['x-path'], undefined, 'the app was not reached')
    const body = reply.body.toString()
    assert.match(body, /Continue to the site/)
    assert.match(body, /href="\/__open-tunnel\/continue\?to=%2Fpage%3Fx%3D1"/)
    assert.ok(body.includes(`href="${ABUSE}"`))
  })

  await t.test('scripts, assets and opted-out requests reach the app', async () => {
    assert.equal((await send(port, host, { headers: { accept: 'application/json' } })).status, 201)
    assert.equal((await send(port, host, { headers: { accept: '*/*' } })).status, 201)
    assert.equal((await send(port, host, { headers: { ...HTML, 'open-tunnel-skip-warning': '1' } })).status, 201)
    assert.equal((await send(port, host, { method: 'POST', headers: HTML, body: 'x' })).status, 201)
  })

  await t.test('Continue sets the cookie and redirects only within the site', async () => {
    const go = (to: string) => send(port, host, { path: `/__open-tunnel/continue?to=${encodeURIComponent(to)}` })
    const reply = await go('/hello?n=1')
    assert.equal(reply.status, 303)
    assert.equal(reply.headers.location, '/hello?n=1')
    const cookie = reply.headers['set-cookie']?.[0] ?? ''
    assert.match(cookie, /^open_tunnel_ack=1; Path=\/; Max-Age=3600; HttpOnly; SameSite=Lax$/)
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example']) {
      assert.equal((await go(bad)).headers.location, '/', bad)
    }
    const other = await send(port, host, { path: '/__open-tunnel/anything' })
    assert.equal(other.status, 404)
    assert.equal(other.headers['x-path'], undefined)
  })

  await t.test('after Continue the app gets the page, without the gateway cookie', async () => {
    const reply = await send(port, host, { headers: { ...HTML, cookie: 'theme=dark; open_tunnel_ack=1' } })
    assert.equal(reply.status, 201)
    assert.equal(reply.headers['x-cookie'], 'theme=dark')
    const only = await send(port, host, { headers: { ...HTML, cookie: 'open_tunnel_ack=1' } })
    assert.equal(only.headers['x-cookie'], '(none)')
  })

  await t.test('WebSockets (hot reload) skip the warning', async () => {
    assert.equal(await websocketEcho(port, host, 'hmr'), 'hmr')
  })

  await t.test('token tunnels never show the warning', async () => {
    assert.equal((await send(port, `owned.localhost:${port}`, { headers: HTML })).status, 201)
  })

  await t.test('names need a token, and bad tokens are not downgraded', async () => {
    await assert.rejects(openTunnel({ server: `http://localhost:${port}`, port: appPort, name: 'mine' }), /Custom names need a token/)
    await assert.rejects(openTunnel({ server: `http://localhost:${port}`, token: 'wrong', port: appPort }), /Invalid token/)
  })

  await t.test('the admin list is for direct loopback callers only', async () => {
    const list = await admin(port, '/_admin/tunnels')
    assert.equal(list.status, 200)
    const json = JSON.parse(list.body.toString()) as { tunnels: { name: string; anonymous: boolean; creatorIp: string; expiresAt: string | null }[] }
    const entry = json.tunnels.find(item => item.name === tunnel.name)
    assert.equal(entry?.anonymous, true)
    assert.equal(entry?.creatorIp, '127.0.0.1')
    assert.ok(entry?.expiresAt)
    assert.equal(json.tunnels.find(item => item.name === 'owned')?.expiresAt, null)
    assert.equal((await admin(port, '/_admin/tunnels', 'GET', { 'x-forwarded-for': '1.2.3.4' })).status, 404)
    assert.equal((await admin(port, '/_admin/ban?ip=1.2.3.4')).status, 405)
    const viaTunnel = await send(port, `owned.localhost:${port}`, { path: '/_admin/tunnels' })
    assert.equal(viaTunnel.headers['x-path'], '/_admin/tunnels', 'tunnel hosts forward to the app')
  })
})

test('a private gateway tells tokenless clients what to do', async t => {
  const { gateway, port } = await startGateway({ open: false })
  t.after(() => gateway.close())
  await assert.rejects(openTunnel({ server: `http://localhost:${port}`, port: 3000 }), /This gateway needs a token/)
})

test('an open gateway needs an abuse URL', () => {
  assert.throws(() => createGateway({ publicUrl: 'http://localhost:0', tokens: [], open: true }), /abuseUrl/)
})

test('per-IP and gateway-wide caps for anonymous tunnels', async t => {
  const { gateway, port } = await startGateway({ maxAnonTunnelsPerIp: 1, maxAnonTunnels: 2 })
  t.after(() => gateway.close())
  assert.equal(await registerAnonymous(port, '198.51.100.1'), 201)
  assert.equal(await registerAnonymous(port, '198.51.100.1'), 429)
  assert.equal(await registerAnonymous(port, '198.51.100.2'), 201)
  assert.equal(await registerAnonymous(port, '198.51.100.3'), 503)
  assert.equal(await registerAnonymous(port, '198.51.100.3', { port: 3000, name: 'chosen' }), 403)
})

test('hourly create limit per IP', async t => {
  const { gateway, port } = await startGateway({ anonCreatesPerHour: 2, maxAnonTunnelsPerIp: 10 })
  t.after(() => gateway.close())
  assert.equal(await registerAnonymous(port, '198.51.100.9'), 201)
  assert.equal(await registerAnonymous(port, '198.51.100.9'), 201)
  assert.equal(await registerAnonymous(port, '198.51.100.9'), 429)
  assert.equal(await registerAnonymous(port, '198.51.100.10'), 201)
})

test('anonymous links expire and the client stops instead of renewing', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway({ anonTtlMs: 600 })
  t.after(async () => {
    await gateway.close()
    app.close()
  })
  const events: TunnelEvent['type'][] = []
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, port: appPort, sockets: 1, onEvent: event => events.push(event.type) })
  t.after(() => tunnel.close())
  const host = `${tunnel.name}.localhost:${port}`
  assert.equal((await send(port, host)).status, 201)
  await waitFor(async () => (events.includes('expired') ? true : undefined), 5000)
  assert.equal((await send(port, host)).status, 404)
  const list = JSON.parse((await admin(port, '/_admin/tunnels')).body.toString()) as { tunnels: unknown[] }
  assert.equal(list.tunnels.length, 0, 'no replacement tunnel was registered')
})

test('the traffic limit closes an anonymous tunnel', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway({ anonMaxBytes: 1000 })
  t.after(async () => {
    await gateway.close()
    app.close()
  })
  const events: TunnelEvent['type'][] = []
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, port: appPort, sockets: 1, onEvent: event => events.push(event.type) })
  t.after(() => tunnel.close())
  const host = `${tunnel.name}.localhost:${port}`
  assert.equal((await send(port, host, { method: 'POST', body: 'small' })).status, 201)
  await send(port, host, { method: 'POST', body: Buffer.alloc(4000, 1) }).catch(() => undefined)
  await waitFor(async () => ((await send(port, host)).status === 404 ? true : undefined), 5000)
  await waitFor(async () => (events.includes('fatal') ? true : undefined), 5000)
})

test('the owner can ban a tunnel and its creator, then lift the ban', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway()
  t.after(async () => {
    await gateway.close()
    app.close()
  })
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, port: appPort, sockets: 1 })
  t.after(() => tunnel.close())
  const host = `${tunnel.name}.localhost:${port}`
  assert.equal((await send(port, host)).status, 201)

  const banned = await admin(port, `/_admin/ban?name=${tunnel.name}`, 'POST')
  assert.equal(banned.status, 200)
  assert.deepEqual(JSON.parse(banned.body.toString()), { removed: [tunnel.name], banned: '127.0.0.1', note: null })
  assert.equal((await send(port, host)).status, 404)
  await assert.rejects(openTunnel({ server: `http://localhost:${port}`, port: appPort }), /may not create tunnels/)
  assert.equal((await admin(port, '/_admin/ban?name=nope', 'POST')).status, 404)
  assert.equal((await admin(port, '/_admin/ban?ip=not-an-ip', 'POST')).status, 400)

  assert.equal((await admin(port, '/_admin/unban?ip=127.0.0.1', 'POST')).status, 200)
  const again = await openTunnel({ server: `http://localhost:${port}`, port: appPort, sockets: 1 })
  await again.close()
})
