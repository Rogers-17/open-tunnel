// End to end on loopback: app <- client (openTunnel) <- gateway (createGateway) <- visitor.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { test } from 'node:test'
import { handleEchoUpgrade } from '../examples/ws-echo.ts'
import { createGateway, type Gateway, type GatewayOptions } from '../src/server/gateway.ts'
import { openTunnel, type Tunnel, type TunnelEvent } from '../src/client/tunnel.ts'
import { listen, send, sleep, upgrade, waitFor, websocketEcho } from './helpers.ts'

const TOKEN = 'test-token-0123456789abcdef0123456789'

function createApp(): Server {
  const app = createServer((req, res) => {
    res.writeHead(201, {
      'x-path': req.url ?? '',
      'x-method': req.method ?? '',
      'x-host': req.headers.host ?? '',
      'x-fwd-host': String(req.headers['x-forwarded-host'] ?? ''),
      'x-fwd-for': String(req.headers['x-forwarded-for'] ?? ''),
    })
    req.pipe(res)
  })
  app.on('upgrade', (req, socket, head) => handleEchoUpgrade(req, socket, head))
  return app
}

async function startGateway(overrides: Partial<GatewayOptions> = {}): Promise<{ gateway: Gateway; port: number }> {
  const gateway = createGateway({ publicUrl: 'http://localhost:0', tokens: [TOKEN], port: 0, log: () => {}, ...overrides })
  const url = await gateway.listen()
  return { gateway, port: Number(url.port) }
}

async function register(port: number, body: unknown, token = TOKEN): Promise<{ status: number; json: Record<string, unknown> }> {
  const reply = await send(port, `localhost:${port}`, {
    method: 'POST',
    path: '/api/tunnels',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: reply.status, json: JSON.parse(reply.body.toString()) as Record<string, unknown> }
}

test('share a local app through the gateway', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway()
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, token: TOKEN, port: appPort, name: 'myapp', sockets: 3 })
  t.after(async () => {
    await tunnel.close()
    await gateway.close()
    if (app.listening) app.close()
  })
  const host = `myapp.localhost:${port}`

  await t.test('returns the public URL', () => {
    assert.equal(tunnel.url, `http://myapp.localhost:${port}`)
    assert.equal(tunnel.name, 'myapp')
  })

  await t.test('parallel requests keep their paths and queries', async () => {
    await Promise.all(
      [1, 2, 3, 4, 5, 6, 7, 8].map(async i => {
        const reply = await send(port, host, { path: `/hello?n=${i}` })
        assert.equal(reply.status, 201)
        assert.equal(reply.headers['x-path'], `/hello?n=${i}`)
      }),
    )
  })

  await t.test('binary POST bodies round-trip with the status code', async () => {
    const body = Buffer.from([0, 255, 2, 13, 10])
    const reply = await send(port, host, { method: 'POST', path: '/upload', body })
    assert.equal(reply.status, 201)
    assert.equal(reply.headers['x-method'], 'POST')
    assert.deepEqual(reply.body, body)
  })

  await t.test('Host is rewritten for the app and forwarding headers are set', async () => {
    // A loopback peer stands in for Caddy here, so only the last (Caddy-appended) entry is kept.
    const reply = await send(port, host, { headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' } })
    assert.equal(reply.headers['x-host'], `localhost:${appPort}`)
    assert.equal(reply.headers['x-fwd-host'], host)
    assert.equal(reply.headers['x-fwd-for'], '203.0.113.7')
  })

  await t.test('WebSockets work through the tunnel', async () => {
    assert.equal(await websocketEcho(port, host, 'hello hmr'), 'hello hmr')
  })

  await t.test('unknown names get 404 and absolute targets get 400', async () => {
    assert.equal((await send(port, `nope.localhost:${port}`)).status, 404)
    assert.equal((await send(port, host, { path: '//example.org' })).status, 400)
    assert.equal((await send(port, `evil.example.com`)).status, 404)
  })

  await t.test('opening a tunnel with a bad token or a taken name fails clearly', async () => {
    await assert.rejects(
      openTunnel({ server: `http://localhost:${port}`, token: 'wrong', port: appPort, name: 'other' }),
      /Invalid or missing token/,
    )
    await assert.rejects(openTunnel({ server: `http://localhost:${port}`, token: TOKEN, port: appPort, name: 'myapp' }), /in use/)
  })

  await t.test('the gateway validates names and port itself', async () => {
    assert.equal((await register(port, { name: 'admin', port: 3000 })).status, 400)
    assert.equal((await register(port, { name: 'bad_name', port: 3000 })).status, 400)
    assert.equal((await register(port, { name: 'ok', port: 0 })).status, 400)
    assert.equal((await register(port, { port: 3000 }, 'wrong')).status, 401)
  })

  await t.test('data connections need the right tunnel secret and version', async () => {
    const created = await register(port, { port: appPort })
    assert.equal(created.status, 201)
    assert.match(String(created.json.name), /^[a-z]+-[a-z]+-\d{4}$/)
    const id = String(created.json.id)
    const connect = (secret: string, version = '1') =>
      upgrade(port, `localhost:${port}`, '/api/connect', {
        upgrade: 'open-tunnel',
        authorization: `Bearer ${secret}`,
        'x-open-tunnel-id': id,
        'x-open-tunnel-version': version,
      })
    assert.equal((await connect('wrong')).status, 401)
    assert.equal((await connect(String(created.json.secret), '99')).status, 400)
    const ok = await connect(String(created.json.secret))
    assert.equal(ok.status, 101)
    ok.socket?.destroy()
  })

  await t.test('Caddy ask endpoint only approves live hosts', async () => {
    const ask = (domain: string) => send(port, `127.0.0.1:${port}`, { path: `/_caddy/ask?domain=${domain}` })
    assert.equal((await ask('localhost')).status, 200)
    assert.equal((await ask('myapp.localhost')).status, 200)
    assert.equal((await ask('nope.localhost')).status, 404)
    const proxied = await send(port, `127.0.0.1:${port}`, { path: '/_caddy/ask?domain=localhost', headers: { 'x-forwarded-for': '1.2.3.4' } })
    assert.equal(proxied.status, 404, 'requests relayed by Caddy cannot use the ask endpoint')
  })

  await t.test('visitors get 502 when the local app is offline', async () => {
    app.closeAllConnections()
    app.close()
    await once(app, 'close')
    const reply = await send(port, host)
    assert.equal(reply.status, 502)
    assert.match(reply.body.toString(), /nothing is listening on localhost/)
  })
})

test('closing the tunnel frees the name immediately', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway()
  t.after(async () => {
    await gateway.close()
    app.close()
  })
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, token: TOKEN, port: appPort, name: 'bye', sockets: 1 })
  assert.equal((await send(port, `bye.localhost:${port}`)).status, 201)
  await tunnel.close()
  assert.equal((await send(port, `bye.localhost:${port}`)).status, 404)
})

test('registrations without connections expire after the grace period', async t => {
  const { gateway, port } = await startGateway({ gracePeriodMs: 100 })
  t.after(() => gateway.close())
  const created = await register(port, { name: 'ghost', port: 3000 })
  assert.equal(created.status, 201)
  await sleep(250)
  assert.equal((await send(port, `ghost.localhost:${port}`)).status, 404)
})

test('the client reconnects and re-registers after a gateway restart', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const first = await startGateway()
  let gateway = first.gateway
  const port = first.port
  const events: TunnelEvent['type'][] = []
  const tunnel: Tunnel = await openTunnel({
    server: `http://localhost:${port}`,
    token: TOKEN,
    port: appPort,
    name: 'phoenix',
    sockets: 2,
    onEvent: event => events.push(event.type),
  })
  t.after(async () => {
    await tunnel.close()
    await gateway.close()
    app.close()
  })

  await gateway.close()
  gateway = (await startGateway({ port })).gateway
  const status = await waitFor(async () => {
    const reply = await send(port, `phoenix.localhost:${port}`)
    return reply.status === 201 ? reply.status : undefined
  })
  assert.equal(status, 201)
  assert.equal(tunnel.url, `http://phoenix.localhost:${port}`)
  assert.ok(!events.includes('url-changed'))
})

test('visitors over the rate limit get 429', async t => {
  const app = createApp()
  const appPort = await listen(app)
  const { gateway, port } = await startGateway({ rateLimitPerMinute: 2 })
  const tunnel = await openTunnel({ server: `http://localhost:${port}`, token: TOKEN, port: appPort, name: 'limited', sockets: 1 })
  t.after(async () => {
    await tunnel.close()
    await gateway.close()
    app.close()
  })
  const host = `limited.localhost:${port}`
  assert.equal((await send(port, host)).status, 201)
  assert.equal((await send(port, host)).status, 201)
  assert.equal((await send(port, host)).status, 429)
})
