# Changelog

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
