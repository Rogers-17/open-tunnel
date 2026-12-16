import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseClientArgs } from '../src/client/args.ts'
import { parseServerArgs } from '../src/server/args.ts'

const env = { OPEN_TUNNEL_SERVER: 'https://tunnel.example.com', OPEN_TUNNEL_TOKEN: 'tok' }
const TOKEN = 'x'.repeat(32)

test('client: env fallbacks and defaults', () => {
  const result = parseClientArgs(['5173', '--name', 'MyApp'], env)
  assert.ok(result.ok && result.value.kind === 'run')
  const options = result.value.options
  assert.equal(options.port, 5173)
  assert.equal(options.name, 'myapp')
  assert.equal(options.server.origin, 'https://tunnel.example.com')
  assert.equal(options.token, 'tok')
  assert.equal(options.hostHeader, 'rewrite')
  assert.equal(options.sockets, 6)
})

test('client: flags override env', () => {
  const result = parseClientArgs(['3000', '--server', 'http://localhost:8080', '--token', 'flag', '--host-header', 'preserve', '--sockets', '2'], env)
  assert.ok(result.ok && result.value.kind === 'run')
  assert.equal(result.value.options.server.origin, 'http://localhost:8080')
  assert.equal(result.value.options.token, 'flag')
  assert.equal(result.value.options.hostHeader, 'preserve')
  assert.equal(result.value.options.sockets, 2)
})

test('client: helpful errors', () => {
  const cases: [string[], Record<string, string>, RegExp][] = [
    [['5173'], {}, /OPEN_TUNNEL_SERVER/],
    [['5173'], { OPEN_TUNNEL_SERVER: env.OPEN_TUNNEL_SERVER }, /OPEN_TUNNEL_TOKEN/],
    [[], env, /exactly one port/],
    [['70000'], env, /not a valid port/],
    [['3000abc'], env, /not a valid port/],
    [['5173', '--server', 'http://tunnel.example.com'], env, /plain http/],
    [['5173', '--server', 'https://tunnel.example.com/path'], env, /path/],
    [['5173', '--name', 'bad_name'], env, /Invalid name/],
    [['5173', '--host-header', 'nope'], env, /host-header/],
    [['5173', '--sockets', '99'], env, /--sockets/],
    [['5173', '--unknown'], env, /Unknown option/],
  ]
  for (const [argv, environment, pattern] of cases) {
    const result = parseClientArgs(argv, environment)
    assert.equal(result.ok, false, argv.join(' '))
    if (!result.ok) assert.match(result.error, pattern, argv.join(' '))
  }
})

test('client: help and version', () => {
  assert.deepEqual(parseClientArgs(['--help'], {}), { ok: true, value: { kind: 'help' } })
  assert.deepEqual(parseClientArgs(['-v'], {}), { ok: true, value: { kind: 'version' } })
})

test('server: parses flags and env', () => {
  const result = parseServerArgs(['--public-url', 'https://tunnel.example.com'], { OPEN_TUNNEL_TOKENS: `${TOKEN}, ${TOKEN}y` })
  assert.ok(result.ok && result.value.kind === 'run')
  assert.equal(result.value.options.port, 8080)
  assert.equal(result.value.options.host, '127.0.0.1')
  assert.deepEqual(result.value.options.tokens, [TOKEN, `${TOKEN}y`])

  const fromEnv = parseServerArgs([], { OPEN_TUNNEL_PUBLIC_URL: 'http://localhost:8080', OPEN_TUNNEL_PORT: '9000', OPEN_TUNNEL_TOKENS: TOKEN })
  assert.ok(fromEnv.ok && fromEnv.value.kind === 'run')
  assert.equal(fromEnv.value.options.port, 9000)
})

test('server: refuses weak or missing tokens and bad public URLs', () => {
  const cases: [string[], Record<string, string>, RegExp][] = [
    [['--public-url', 'https://tunnel.example.com'], {}, /OPEN_TUNNEL_TOKENS is not set/],
    [['--public-url', 'https://tunnel.example.com'], { OPEN_TUNNEL_TOKENS: 'short' }, /at least 32/],
    [[], { OPEN_TUNNEL_TOKENS: TOKEN }, /Missing --public-url/],
    [['--public-url', 'https://203.0.113.7'], { OPEN_TUNNEL_TOKENS: TOKEN }, /domain name/],
    [['--public-url', 'https://tunnel.example.com/x'], { OPEN_TUNNEL_TOKENS: TOKEN }, /bare origin/],
    [['--public-url', 'https://tunnel.example.com', '--port', '0'], { OPEN_TUNNEL_TOKENS: TOKEN }, /valid port/],
  ]
  for (const [argv, environment, pattern] of cases) {
    const result = parseServerArgs(argv, environment)
    assert.equal(result.ok, false, argv.join(' '))
    if (!result.ok) assert.match(result.error, pattern, argv.join(' '))
  }
})
