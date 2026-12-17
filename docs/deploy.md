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
(If you will run the gateway in open mode, use the wildcard setup in step 11a instead.)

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

## 11. Optional: open mode (anyone can share, no token)

With `--open`, anyone who knows your gateway URL can share without a token:

```
npx @rogers-17/open-tunnel 5173 --server https://tunnel.example.com
```

Anonymous tunnels are limited so the gateway survives strangers:

| Limit | Value |
| --- | --- |
| Name | random only (no `--name`, so nobody gets `paypal-login.<your domain>`) |
| Lifetime | 60 minutes, then the link ends |
| Visitors | see a warning page with a **Report abuse** link before the app (page loads only; API calls and hot reload pass) |
| Per creator IP | 2 links at once, 10 new links per hour |
| Whole gateway | 20 anonymous links at once |
| Traffic | 500 MB per link (both directions), then it is closed |

Token holders are unaffected: chosen names, no time limit, no warning page.

**Before you switch it on, understand what you are taking on.** Free tunnel services attract phishing pages and
malware. They would be served from your domain and your server: Google Safe Browsing can flag the domain, and AWS
can receive abuse reports about your account. Watch the logs, ban quickly, and turn it off if it gets out of hand.

Do these steps in order.

### 11a. Wildcard certificate first

On-demand TLS (step 9) issues one certificate per tunnel name. Let's Encrypt allows 50 new certificates per week
for your domain, and random anonymous names would use that up within hours. One wildcard certificate fixes that,
and also stops new names showing up in public certificate logs, where scanners find them within seconds.

These commands are for DuckDNS on Ubuntu (x86 instances such as t3.micro; use `arch=arm64` on t4g). Ubuntu's own
Caddy package can't add plugins, so download a Caddy build that includes the DuckDNS plugin and switch to it:

```
curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=amd64&p=github.com/caddy-dns/duckdns" -o caddy-duckdns
chmod +x caddy-duckdns
./caddy-duckdns list-modules | grep duckdns          # dns.providers.duckdns
sudo dpkg-divert --divert /usr/bin/caddy.default --rename /usr/bin/caddy
sudo install -m 755 caddy-duckdns /usr/bin/caddy.custom
sudo update-alternatives --install /usr/bin/caddy caddy /usr/bin/caddy.default 10
sudo update-alternatives --install /usr/bin/caddy caddy /usr/bin/caddy.custom 50
caddy list-modules | grep duckdns                    # dns.providers.duckdns
```

Give Caddy your DuckDNS token (the long code at the top of duckdns.org after you sign in). Type it in the editor,
not on the command line, so it stays out of your shell history:

```
sudo install -m 600 /dev/null /etc/caddy/duckdns.env
sudo nano /etc/caddy/duckdns.env                     # DUCKDNS_API_TOKEN=<your duckdns token>
sudo mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nEnvironmentFile=/etc/caddy/duckdns.env\n' | sudo tee /etc/systemd/system/caddy.service.d/duckdns.conf
sudo systemctl daemon-reload
```

Switch to the wildcard Caddyfile:

```
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.on-demand
sudo curl -fsSL https://raw.githubusercontent.com/Rogers-17/open-tunnel/main/examples/Caddyfile.wildcard -o /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile                       # set your email and replace mytunnel.duckdns.org (2 places)
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl restart caddy
sleep 30; sudo journalctl -u caddy -n 40 --no-pager | grep -iE 'certificate obtained|error'
curl https://tunnel.example.com/healthz              # ok
```

Look for `certificate obtained successfully` for both `tunnel.example.com` and `*.tunnel.example.com`. DNS
validation can take a minute or two; Caddy retries by itself.

**To undo:** `sudo cp /etc/caddy/Caddyfile.on-demand /etc/caddy/Caddyfile`,
`sudo update-alternatives --set caddy /usr/bin/caddy.default`, `sudo systemctl restart caddy`.

### 11b. A spending alert

AWS console → **Billing and Cost Management → Budgets → Create budget** → monthly cost budget (for example $10) with
an email alert. Strangers' traffic leaves your instance, and AWS bills outbound traffic beyond the free allowance.

### 11c. Switch on open mode

Open mode needs open-tunnel 0.2.0 or newer on the server:

```
sudo npm install -g @rogers-17/open-tunnel@latest
open-tunnel-server --version                         # 0.2.0 or newer
```

Then add two lines to `/etc/open-tunnel.env` (`sudo nano /etc/open-tunnel.env`):

```
OPEN_TUNNEL_OPEN=true
OPEN_TUNNEL_ABUSE_URL=https://github.com/<you>/open-tunnel/issues/new
```

The abuse URL must be `https://`. It is the **Report abuse** link on the warning page; a GitHub "new issue" page works
and doesn't publish your email. Keep `OPEN_TUNNEL_TOKENS` for yourself and people you trust.

```
sudo systemctl restart open-tunnel
sleep 3; sudo journalctl -u open-tunnel -n 10 --no-pager | grep -E 'mode|abuse'
```

You should see `mode: open (anonymous tunnels: ...)` and your abuse URL.

### 11d. Test it

From a laptop with **no** `OPEN_TUNNEL_TOKEN` set (in PowerShell: `Remove-Item Env:OPEN_TUNNEL_TOKEN`):

```
npx -y @rogers-17/open-tunnel 5173 --server https://tunnel.example.com
```

Open the printed link on your phone: warning page → **Continue to the site** → your app.

### 11e. Watch and ban (kill switch)

These only answer on the server itself (over SSH). Nothing from the internet can reach them.

| Task | Command |
| --- | --- |
| List tunnels (name, anonymous, creator IP, expiry, traffic) | `curl -s http://127.0.0.1:8080/_admin/tunnels` |
| Close a tunnel and ban whoever created it | `curl -s -X POST "http://127.0.0.1:8080/_admin/ban?name=<name>"` |
| Ban an address (closes its anonymous tunnels) | `curl -s -X POST "http://127.0.0.1:8080/_admin/ban?ip=<ip>"` |
| Lift a ban | `curl -s -X POST "http://127.0.0.1:8080/_admin/unban?ip=<ip>"` |
| Watch anonymous tunnels being created | `journalctl -u open-tunnel -f \| grep anonymous` |

Bans last until the gateway restarts. To keep one, add the address to `OPEN_TUNNEL_BANNED_IPS=1.2.3.4,5.6.7.8` in
`/etc/open-tunnel.env` and restart. The gateway logs each anonymous tunnel's creator IP so you can act on reports.

**To switch open mode off:** delete the `OPEN_TUNNEL_OPEN` line and restart. Anonymous tunnels end immediately.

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
| `Invalid token` | The token on the laptop doesn't match `/etc/open-tunnel.env` |
| `This gateway needs a token` | No token on the laptop, and the gateway isn't in open mode |
| `Custom names need a token` | Anonymous links get random names. Drop `--name`, or use a token |
| `The public gateway is full` / `Too many anonymous links` | Open-mode limits. Wait, or stop another link |
| Wildcard certificate never arrives | `journalctl -u caddy` shows the DNS error. Check the DuckDNS token in `/etc/caddy/duckdns.env` and that `caddy list-modules` lists `dns.providers.duckdns` |
| `could not open a data connection` | Something between laptop and gateway blocks HTTP Upgrade. Use the Caddyfile from this repo |
| Browser certificate error on first visit | Wait a few seconds and refresh. Check `journalctl -u caddy` for Let's Encrypt errors (ports 80/443 must be open) |
| `502 nothing is listening on localhost:5173` | Your dev server isn't running on that port |
| `503 Tunnel busy` | The laptop is reconnecting or overloaded. Check the client terminal |
| `404 No tunnel named …` | The client isn't running, or you mistyped the name |
