// Demo app for trying open-tunnel: npm run demo, then share port 3000.
import { createServer } from 'node:http'
import { handleEchoUpgrade } from './ws-echo.ts'

const port = Number(process.env.PORT ?? 3000)

const page = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>open-tunnel demo</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem}code{background:#f3f3f3;padding:.1rem .3rem;border-radius:4px}</style>
<h1>Hello from port ${port}</h1>
<p>If you can read this through your tunnel URL, HTTP forwarding works.</p>
<p>WebSocket: <strong id="ws">connecting…</strong></p>
<script>
  const out = document.getElementById('ws')
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws')
  ws.onopen = () => ws.send('ping ' + new Date().toLocaleTimeString())
  ws.onmessage = event => { out.textContent = 'echo received: ' + event.data }
  ws.onerror = () => { out.textContent = 'failed' }
</script>`

const server = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(page)
    return
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(
    `open-tunnel demo | hello from port ${port}\n` +
      `${req.method} ${req.url}\n` +
      `host: ${req.headers.host}\n` +
      `x-forwarded-host: ${req.headers['x-forwarded-host'] ?? '-'}\n`,
  )
})

server.on('upgrade', (req, socket, head) => {
  if (req.url === '/ws') handleEchoUpgrade(req, socket, head)
  else socket.destroy()
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Demo app on http://localhost:${port} (WebSocket echo at /ws)`)
})
