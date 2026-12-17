# Changelog

## 0.2.1 (2026-12-17)

Docs and package metadata only. No code, protocol or behaviour changes.

- The package homepage now points to the website and docs at https://tunnel.mohammednrogers.online.
- README: a link to the website and docs.
- Deploy guide: update the gateway to 0.2.0 or newer before enabling open mode.

## 0.2.0 (2026-12-16)

Open gateways: anyone can share without a token, if the gateway owner allows it.

- `open-tunnel-server --open --abuse-url <https url>` (or `OPEN_TUNNEL_OPEN=true`, `OPEN_TUNNEL_ABUSE_URL`) lets
  tokenless clients create **anonymous tunnels**. Off by default; existing gateways behave as before.
- Anonymous tunnels get random names only, end after 60 minutes, and show visitors a warning page with a
  "Report abuse" link before page loads. Assets, `fetch` calls and WebSockets (hot reload) pass straight through.
- Limits for anonymous tunnels: 2 per creator IP at once, 10 new per IP per hour, 20 per gateway, 500 MB of traffic each.
- Owner kill switch on the server: `GET /_admin/tunnels`, `POST /_admin/ban?name=|ip=`, `POST /_admin/unban?ip=`
  (loopback only, never reachable through Caddy). `OPEN_TUNNEL_BANNED_IPS` keeps bans across restarts.
- `open-tunnel` no longer requires a token. Without one it asks for an anonymous link, prints its expiry time,
  and exits cleanly when the link ends. A private gateway now says "This gateway needs a token".
- `examples/Caddyfile.wildcard` and a deploy guide section for one wildcard certificate (DuckDNS DNS plugin),
  which open mode needs to stay within Let's Encrypt limits.
- README: a "Who are you?" guide, sharing without a token, and warnings about scanners and dev-server proxies.
- Protocol stays version 1: the register response gains optional `anonymous` and `expiresAt` fields.

## 0.1.0 (2026-12-16)

First public release.

- `open-tunnel <port> --name <name>` shares `localhost:<port>` at `https://<name>.<your-gateway>`.
- `open-tunnel-server` is a self-hosted gateway, meant to run behind Caddy with on-demand TLS.
- HTTP streaming and WebSocket forwarding, so hot reload keeps working for visitors.
- Outbound-only connections from the laptop over HTTP Upgrade: no open ports, no router setup.
- Automatic reconnect with backoff. Names are held for 30 seconds so a reconnecting client keeps its URL.
- Client tokens, plus limits on tunnels per token, idle connections per tunnel, and requests per visitor IP.
- Request logs never include query strings, headers or bodies.
- Programmatic API: `createGateway` and `openTunnel`.
- Guide for deploying on Amazon EC2 with Caddy, systemd and an optional free DuckDNS domain.
- Requires Node.js 22 or newer. No runtime dependencies.
