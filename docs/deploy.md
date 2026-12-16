# Deploy the gateway on Amazon EC2

This guide puts `open-tunnel-server` on an EC2 instance behind Caddy, which handles HTTPS automatically.
Replace `tunnel.example.com` with your own subdomain throughout.

**You need:** an EC2 instance (t3.micro / t4g.micro is plenty), a domain whose DNS you control, and SSH access.

```
visitor ──HTTPS:443──▶ Caddy ──▶ open-tunnel-server 127.0.0.1:8080 ◀── your laptop (outbound HTTPS)
```

## 1. Give the instance a fixed IP

A normal EC2 public IP changes when the instance stops and starts, which would break your DNS.

EC2 console → **Elastic IPs** → **Allocate Elastic IP address** → select it → **Actions → Associate** → choose your instance.

## 2. Open only ports 22, 80 and 443

EC2 console → your instance → **Security** → security group → **Edit inbound rules**:

| Type | Port | Source |
| --- | --- | --- |
| SSH | 22 | My IP |
| HTTP | 80 | 0.0.0.0/0 and ::/0 (Let's Encrypt validation and redirects) |
| HTTPS | 443 | 0.0.0.0/0 and ::/0 |

**Do not open 8080.** The gateway only listens on 127.0.0.1.

## 3. Point DNS at the Elastic IP

At your DNS provider (or Route 53), create two records:

| Type | Name | Value |
| --- | --- | --- |
| A | `tunnel.example.com` | your Elastic IP |
| A | `*.tunnel.example.com` | your Elastic IP |

**No domain? Use DuckDNS (free).** Sign in at [duckdns.org](https://www.duckdns.org), add a name such as
`mytunnel`, and set its IP to your Elastic IP. DuckDNS answers for every name under it, so
`mytunnel.duckdns.org` and `anything.mytunnel.duckdns.org` both point at your instance. No extra records are needed.
Use `https://mytunnel.duckdns.org` as your public URL everywhere this guide says `https://tunnel.example.com`.
(`duckdns.org` is on the Public Suffix List, so Let's Encrypt certificate limits apply to your name alone.)

Check from your laptop (allow a few minutes to propagate):

```
nslookup tunnel.example.com
nslookup anything.tunnel.example.com
```

## 4. Install Node.js 22

SSH in (`ssh -i your-key.pem ubuntu@<elastic-ip>`, or `ec2-user@` on Amazon Linux). Check your OS with `cat /etc/os-release`.

Ubuntu 26.04 (its own packages ship Node 22):

```
sudo apt-get update && sudo apt-get install -y nodejs npm
```

Older Ubuntu:

```
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

Amazon Linux 2023:

```
curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
sudo dnf install -y nodejs
```

`node --version` should print v22 or newer.

## 5. Install Caddy

Ubuntu 24.04 or newer: `sudo apt-get install -y caddy` from Ubuntu's own packages works.

Older Ubuntu, or for the latest Caddy:

```
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

Amazon Linux 2023 (static binary plus Caddy's official service file). Use `arch=arm64` on Graviton (t4g) instances:

```
curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=amd64" -o caddy
sudo install -m 755 caddy /usr/bin/caddy
sudo groupadd --system caddy
sudo useradd --system --gid caddy --create-home --home-dir /var/lib/caddy --shell /usr/sbin/nologin caddy
sudo mkdir -p /etc/caddy
sudo curl -fsSL https://raw.githubusercontent.com/caddyserver/dist/master/init/caddy.service -o /etc/systemd/system/caddy.service
sudo systemctl daemon-reload
```

## 6. Install the gateway

```
sudo npm install -g @rogers-17/open-tunnel
which open-tunnel-server                 # usually /usr/local/bin/open-tunnel-server
sudo useradd --system --no-create-home --shell /usr/sbin/nologin opentunnel
```

<details>
<summary>From source instead (to run unreleased changes)</summary>

```
sudo git clone https://github.com/Rogers-17/open-tunnel.git /opt/open-tunnel
cd /opt/open-tunnel
sudo npm ci
sudo npm run build
```

Then in step 8, set `ExecStart=/usr/bin/node /opt/open-tunnel/dist/server/cli.js` in the service file.
</details>

## 7. Create a token and the config file

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Copy the output, then:

```
sudo install -m 600 /dev/null /etc/open-tunnel.env
sudo nano /etc/open-tunnel.env
```

```
OPEN_TUNNEL_PUBLIC_URL=https://tunnel.example.com
OPEN_TUNNEL_TOKENS=<paste-token-here>
```

Add more tokens comma-separated, one per person you trust to share through this gateway.

## 8. Run the gateway as a service

```
sudo curl -fsSL https://raw.githubusercontent.com/Rogers-17/open-tunnel/main/examples/open-tunnel.service -o /etc/systemd/system/open-tunnel.service
sudo systemctl daemon-reload
sudo systemctl enable --now open-tunnel
sleep 3
curl http://127.0.0.1:8080/healthz      # ok
```

If `which open-tunnel-server` printed a different path in step 6, fix `ExecStart` in
`/etc/systemd/system/open-tunnel.service`, then run `sudo systemctl daemon-reload && sudo systemctl restart open-tunnel`.
If `curl` can't connect, `sudo journalctl -u open-tunnel -n 30 --no-pager` shows why (usually a typo in `/etc/open-tunnel.env`).

## 9. Configure Caddy

```
sudo curl -fsSL https://raw.githubusercontent.com/Rogers-17/open-tunnel/main/examples/Caddyfile -o /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile          # set your email
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl enable caddy
sudo systemctl restart caddy
```

`validate` should end with `Valid configuration`.

The Caddyfile uses **on-demand TLS**. Caddy asks the gateway (`/_caddy/ask`) before issuing a certificate,
so it only gets certificates for `tunnel.example.com` and for tunnels that are live. No wildcard certificate or DNS plugin is needed.
The first visit to a new name takes 1-3 seconds while the certificate is issued.

Check from your laptop:

```
curl https://tunnel.example.com/healthz     # ok
```

## 10. Share from your laptop

```powershell
$env:OPEN_TUNNEL_SERVER = "https://tunnel.example.com"
$env:OPEN_TUNNEL_TOKEN  = "<the token from step 7>"
npx @rogers-17/open-tunnel 5173 --name myapp
```

Open the printed URL on your phone using mobile data (not Wi-Fi) to prove it works from outside your network.

## Operating it

| Task | Command |
| --- | --- |
| Gateway logs (one line per request) | `journalctl -u open-tunnel -f` |
| Caddy and certificate logs | `journalctl -u caddy -f` |
| Add or revoke a token | edit `/etc/open-tunnel.env`, then `sudo systemctl restart open-tunnel` |
| Update | `sudo npm install -g @rogers-17/open-tunnel@latest && sudo systemctl restart open-tunnel` |

Restarting the gateway drops live tunnels for a moment. Clients reconnect and re-register automatically.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `Could not reach the gateway` | DNS not pointing at the Elastic IP, port 443 not open, or Caddy not running |
| `Invalid or missing token` | The token on the laptop doesn't match `/etc/open-tunnel.env` |
| `could not open a data connection` | Something between laptop and gateway blocks HTTP Upgrade. Use the Caddyfile from this repo |
| Browser certificate error on first visit | Wait a few seconds and refresh. Check `journalctl -u caddy` for Let's Encrypt errors (ports 80/443 must be open) |
| `502 nothing is listening on localhost:5173` | Your dev server isn't running on that port |
| `503 Tunnel busy` | The laptop is reconnecting or overloaded. Check the client terminal |
| `404 No tunnel named …` | The client isn't running, or you mistyped the name |
