# open-tunnel

[![CI](https://github.com/Rogers-17/open-tunnel/actions/workflows/ci.yml/badge.svg)](https://github.com/Rogers-17/open-tunnel/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@rogers-17/open-tunnel)](https://www.npmjs.com/package/@rogers-17/open-tunnel)

Share the dev server running on your laptop at a real URL such as
`https://myapp.tunnel.yourdomain.com`, through a gateway **you host yourself**.

**Website and docs: [tunnel.mohammednrogers.online](https://tunnel.mohammednrogers.online)**

```
npx @rogers-17/open-tunnel 5173 --name myapp

open-tunnel  sharing localhost:5173

  https://myapp.tunnel.yourdomain.com

  ⚠ Anyone with this link can open your app. Dev servers may expose source
    files and any env values bundled into the page.
  Press Ctrl+C to stop sharing.
```

- Works with React/Vite, Next.js, Create React App, Express: anything that speaks HTTP.
- WebSockets work, so hot reload keeps working for the people you share with.
- Your laptop only makes outbound HTTPS connections. No open ports, no router setup.
- Self-hosted and open source. No accounts. No runtime dependencies.
- Sharing stops when you press Ctrl+C.

## Who are you?

open-tunnel needs a **gateway**: a small server that owns a domain and relays visitors to your laptop.
There is no central service. Pick the line that fits you:

| You... | Do this |
| --- | --- |
| were given a gateway URL **and a token** | [Install](#install), then [Share for real](#share-for-real), step 3 |
| were given (or found) the URL of an **open gateway**, no token | [Install](#install), then [Share without a token](#share-without-a-token-open-gateways) |
| want your **own** gateway | [docs/deploy.md](docs/deploy.md): a small server, a (free) domain, about 20 minutes |
| just want to **see it work** on your machine | [Try it locally in 60 seconds](#try-it-locally-in-60-seconds) |

## Install

Requires Node.js 22 or newer.

```
npm install -g @rogers-17/open-tunnel
```

This gives you two commands, `open-tunnel` and `open-tunnel-server`. Or skip installing and run
`npx @rogers-17/open-tunnel <port>` each time.

## How it works

```
visitor ──HTTPS──▶ Caddy (443) ──▶ open-tunnel-server (127.0.0.1:8080)
                                         ▲  picks an idle connection for "myapp"
your laptop: open-tunnel ──outbound──────┘
                 └──▶ localhost:5173
```

The package has two commands:

| Command | Runs on | Does |
| --- | --- | --- |
| `open-tunnel` | your laptop | registers a name with the gateway, keeps a few outbound connections open, forwards each visitor request to `localhost:<port>` |
| `open-tunnel-server` | your server (for example EC2), behind Caddy | routes `<name>.tunnel.yourdomain.com` to the right laptop |

## Try it locally in 60 seconds

No server needed: the gateway runs on your machine and `*.localhost` stands in for your domain.
This uses a clone of the repo, which includes a demo app. Use three terminals in the cloned folder
(PowerShell shown; `npm.cmd` works if `npm.ps1` is blocked).

```powershell
git clone https://github.com/Rogers-17/open-tunnel.git
cd open-tunnel
npm install

# Terminal 1: a demo app on port 3000
npm run demo

# Terminal 2: the gateway
$env:OPEN_TUNNEL_TOKENS = "local-dev-token-change-me-0123456789abcdef"
npm run gateway

# Terminal 3: share port 3000
$env:OPEN_TUNNEL_SERVER = "http://localhost:8080"
$env:OPEN_TUNNEL_TOKEN  = "local-dev-token-change-me-0123456789abcdef"
npm run client -- 3000 --name myapp
```

Open <http://myapp.localhost:8080>. The page shows "Hello from port 3000" and `WebSocket: echo received`.

On macOS/Linux use `export OPEN_TUNNEL_TOKENS=...` instead of `$env:...`.

## Share for real

1. Deploy the gateway once. See **[docs/deploy.md](docs/deploy.md)** (EC2 + Caddy, about 20 minutes).
2. Get a token from the gateway owner (you).
3. On your laptop:

```powershell
$env:OPEN_TUNNEL_SERVER = "https://tunnel.yourdomain.com"
$env:OPEN_TUNNEL_TOKEN  = "<your token>"
open-tunnel 5173 --name myapp
```

To keep the two values for every new terminal on Windows, save them once and reopen the terminal:

```powershell
[Environment]::SetEnvironmentVariable("OPEN_TUNNEL_SERVER", "https://tunnel.yourdomain.com", "User")
[Environment]::SetEnvironmentVariable("OPEN_TUNNEL_TOKEN", "<your token>", "User")
```

Saved values reach **new** terminals only. VS Code terminals keep the values VS Code started with, so quit VS Code
completely (File → Exit) and reopen it.

## Share without a token (open gateways)

Some gateways run in **open mode**, so anyone can share without a token:

```
npx @rogers-17/open-tunnel 5173 --server https://rogers-tunnel.duckdns.org
```

(`rogers-tunnel.duckdns.org` is the author's test gateway. It may be offline or token-only at times.)

```
open-tunnel  sharing localhost:5173

  https://swift-otter-4821.rogers-tunnel.duckdns.org

  Anonymous link: expires at 17:42 (60 min). Visitors see a warning page first.
  ⚠ Anyone with this link can open your app. ...
```

Anonymous links are deliberately limited:

- **Random names only.** `--name` needs a token.
- **60 minutes**, then the link ends and open-tunnel exits. Run it again for a new link.
- **Visitors see a warning page** with a "Report abuse" link before your app (page loads only;
  `fetch` calls, assets and hot reload go straight through). Scripts can skip it with the header
  `open-tunnel-skip-warning: 1`.
- Per address: 2 links at once and 10 new links an hour. Per link: 500 MB of traffic.
- The gateway owner sees your IP address and can ban it.

Requires open-tunnel 0.2.0 or newer.

## Client: `open-tunnel`

```
open-tunnel <port> [options]
```

| Option | Default | Description |
| --- | --- | --- |
| `--name <name>` | random (`swift-otter-4821`) | Subdomain: 1-63 lowercase letters, digits, hyphens |
| `--server <url>` | `$OPEN_TUNNEL_SERVER` | Gateway URL. Must be `https://` (plain `http://` only for localhost) |
| `--token <token>` | `$OPEN_TUNNEL_TOKEN` | Client token. Prefer the env var so it stays out of shell history. Without one, an open gateway gives you an anonymous link |
| `--host-header <mode>` | `rewrite` | `rewrite` sends `Host: localhost:<port>` to your app; `preserve` sends the public host |
| `--sockets <n>` | `6` | Idle connections kept open to the gateway (1-10) |
| `--quiet` | off | Hide per-request log lines |

## Gateway: `open-tunnel-server`

```
open-tunnel-server --public-url https://tunnel.yourdomain.com
```

| Option / env | Default | Description |
| --- | --- | --- |
| `--public-url` / `OPEN_TUNNEL_PUBLIC_URL` | required | Public base URL. Tunnels live at `<name>.<host>` |
| `--port` / `OPEN_TUNNEL_PORT` | `8080` | Listen port |
| `--host` | `127.0.0.1` | Listen address. Keep loopback and let Caddy face the internet |
| `OPEN_TUNNEL_TOKENS` | required unless `--open` | Comma-separated client tokens, at least 32 characters each |
| `--open` / `OPEN_TUNNEL_OPEN=true` | off | Open mode: anyone may create anonymous tunnels (random names, 60 minutes, visitor warning page). Read [deploy.md step 11](docs/deploy.md#11-optional-open-mode-anyone-can-share-no-token) first: it needs a wildcard certificate |
| `--abuse-url` / `OPEN_TUNNEL_ABUSE_URL` | required with `--open` | `https://` link for abuse reports, shown on the warning page |
| `OPEN_TUNNEL_BANNED_IPS` | none | Comma-separated addresses that may not create anonymous tunnels |

Generate a token:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Built-in limits: 5 tunnels per token, 10 idle connections per tunnel, 300 requests per minute per visitor IP.
A tunnel's name is held for 30 seconds after its laptop disconnects, so a reconnecting laptop keeps its URL.
Anonymous tunnels (open mode) add: 2 per creator IP at once, 10 new per IP per hour, 20 on the gateway, 500 MB of traffic each.

Owner-only admin routes answer on the server itself, never through Caddy:
`GET /_admin/tunnels`, `POST /_admin/ban?name=<name>` or `?ip=<ip>`, `POST /_admin/unban?ip=<ip>`
(for example `curl -s http://127.0.0.1:8080/_admin/tunnels` over SSH).

## Framework notes

- **Vite / CRA:** work out of the box. With the default `--host-header rewrite`, your app sees `Host: localhost:<port>`, so host checks pass.
  If hot reload can't connect over HTTPS, set `server.hmr.clientPort: 443` in `vite.config`.
- **Next.js:** if dev assets or HMR are blocked as cross-origin, add your domain to `allowedDevOrigins` in `next.config`
  (for example `['*.tunnel.yourdomain.com']`), or try `--host-header preserve`.
- Your app can read the public host from `X-Forwarded-Host` and the scheme from `X-Forwarded-Proto`.

## Security

- **Anyone with the link can open your app** while you're sharing. Don't share dev servers that hold real data or secrets.
  Vite and other dev servers serve source files, and any `VITE_*`/`NEXT_PUBLIC_*` env values are visible in the page.
- **Bots find new links within seconds.** Every HTTPS certificate is published in public Certificate Transparency
  logs, and scanners probe new names for `/.env`, `/.git/`, backups and keys. Keep such files out of the folder you
  share, and stop sharing when you're done.
- **Your dev server's proxy is shared too.** If `vite.config` (or similar) proxies `/api` to another local server,
  that server is reachable through the tunnel, logins included.
- Only people with a token can create tunnels on your gateway, unless you turn on open mode. Rotate tokens by editing
  `OPEN_TUNNEL_TOKENS` and restarting.
- In open mode the gateway logs each anonymous tunnel's creator IP, so the owner can act on abuse reports.
- The client only ever connects to `localhost:<port>`. Nothing the gateway sends can point it elsewhere.
- Logs record method, path (without query string), status, duration and visitor IP. Never headers, cookies or bodies.

## Programmatic use

```ts
import { openTunnel } from '@rogers-17/open-tunnel'

const tunnel = await openTunnel({ server: 'https://tunnel.yourdomain.com', token: process.env.OPEN_TUNNEL_TOKEN!, port: 5173, name: 'myapp' })
console.log(tunnel.url)
await tunnel.close()
```

Leave out `token` to get an anonymous tunnel from an open gateway; `tunnel.anonymous` and `tunnel.expiresAt` tell you
its limits, and the `expired` event fires when it ends.

`createGateway({ publicUrl, tokens })` starts a gateway the same way (add `open: true, abuseUrl` for open mode).

## Develop

Requires Node 22.18+ for development, because it runs the TypeScript sources directly. The published package runs on Node 22+.
CI runs every check on Windows and Linux with Node 22, 24 and 26.

```
npm install
npm run typecheck
npm run lint
npm test
npm run build     # compiles to dist/
npm link          # optional: puts open-tunnel and open-tunnel-server on your PATH
```

## Roadmap

1. Optional `--password` and `--expires` for shares
2. Local-only named URLs (`myapp.localhost`) without a gateway
3. `open-tunnel --name myapp -- npm run dev`
4. Saved client config (`open-tunnel login`)
5. Request inspector

## License

MIT
