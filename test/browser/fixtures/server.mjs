import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT || 4765)
const NO_STORE = { 'cache-control': 'no-store' }

function html(res, body, headers = {}) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...NO_STORE, ...headers })
  res.end(body)
}

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`
}

const chat = (fast, never) =>
  page(
    'Chat Fixture',
    `<h1>Chat Fixture</h1>
<textarea id="input" rows="2" cols="40">hello</textarea>
<button id="send">Send</button>
<button id="stop" hidden>Stop</button>
<div id="reply"></div>
<script>
const FAST = ${JSON.stringify(fast)};
const NEVER = ${JSON.stringify(never)};
const reply = document.getElementById('reply');
const stop = document.getElementById('stop');
document.getElementById('send').addEventListener('click', () => {
  reply.textContent = '';
  if (NEVER) return;
  if (FAST) { reply.textContent = 'Fast reply finished before the wait.'; return; }
  stop.hidden = false;
  const tokens = ['Hello', ', ', 'this ', 'is ', 'a ', 'streamed ', 'reply ', 'from ', 'the ', 'fixture ', 'page.'];
  let i = 0;
  const timer = setInterval(() => {
    reply.textContent += tokens[i % tokens.length];
    i += 1;
    if (i >= tokens.length * 2) { clearInterval(timer); stop.hidden = true; }
  }, 120);
});
</script>`,
  )

const spa = page(
  'SPA Fixture',
  `<h1>SPA Fixture</h1><button id="go">Next</button><div id="content">page one</div>
<script>
document.getElementById('go').addEventListener('click', () => {
  history.pushState({}, '', '/spa/next');
  document.getElementById('content').textContent = 'page two';
});
</script>`,
)

const ssePage = page(
  'SSE Fixture',
  `<h1>SSE Fixture</h1><div id="events"></div>
<script>
const source = new EventSource('/sse');
source.onmessage = (event) => { document.getElementById('events').textContent += event.data + '\\n'; };
</script>`,
)

const slowPage = page(
  'Slow Fixture',
  `<h1>Slow Fixture</h1><button id="go">Load slow</button><div id="status">idle</div>
<script>
document.getElementById('go').addEventListener('click', async () => {
  document.getElementById('status').textContent = 'loading';
  const response = await fetch('/slow');
  const data = await response.json();
  document.getElementById('status').textContent = 'done: ' + data.ok;
});
</script>`,
)

const apiPage = page(
  'API Fixture',
  `<h1>API Fixture</h1><button id="go">Call 500</button><div id="status">idle</div>
<script>
document.getElementById('go').addEventListener('click', async () => {
  const response = await fetch('/api-status?code=500');
  document.getElementById('status').textContent = 'status: ' + response.status;
});
</script>`,
)

const popupPage = page(
  'Popup Fixture',
  `<h1>Popup Fixture</h1><button id="open">Open popup</button>
<script>
document.getElementById('open').addEventListener('click', () => { window.open('/popup-target', '_blank'); });
</script>`,
)

const wsPage = page(
  'WebSocket Fixture',
  `<h1>WebSocket Fixture</h1><div id="log">idle</div>
<script>
const log = document.getElementById('log');
const socket = new WebSocket('ws://' + location.host + '/ws');
let count = 0;
socket.onopen = () => { log.textContent = 'open'; };
socket.onmessage = () => { count += 1; log.textContent = 'frames: ' + count; };
socket.onclose = () => { log.textContent = 'closed after ' + count + ' frames'; };
</script>`,
)

const downloadPage = page(
  'Download Fixture',
  `<h1>Download Fixture</h1><button id="dl">Download</button>
<script>
document.getElementById('dl').addEventListener('click', () => { location.href = '/download'; });
</script>`,
)

const hugePage = page(
  'Huge Download Fixture',
  `<h1>Huge Download Fixture</h1><button id="dl">Download 300MiB</button>
<script>
document.getElementById('dl').addEventListener('click', () => { location.href = '/download-huge'; });
</script>`,
)

const cspPage = page('CSP Fixture', '<h1>CSP Fixture</h1><textarea id="note" rows="3" cols="40">csp textarea</textarea>')

/**
 * 零高度根容器 + fixed 布局（chat.deepseek.com 这类应用的典型形态）。
 * 回归：早期快照在 body 处就被 `height > 1` 门控挡掉，返回 0 个 ref。
 */
const zeroRootPage = page(
  'Zero Root Fixture',
  `<style>
html, body { margin: 0; height: 0; overflow: hidden; }
#app { position: fixed; inset: 0; overflow: auto; }
</style>
<div id="app">
  <h1>Zero Root Fixture</h1>
  <textarea id="note" rows="2" cols="30" placeholder="给 fixture 发消息"></textarea>
  <button id="send">Send</button>
  <div id="reply"></div>
</div>`,
)

const indexPage = page(
  'Browser Fixture',
  `<h1>Browser Fixture</h1>
<ul>
  <li><a href="/chat">/chat</a> · <a href="/chat?fast=1">/chat?fast=1</a> · <a href="/chat?never=1">/chat?never=1</a></li>
  <li><a href="/spa">/spa</a></li>
  <li><a href="/sse-page">/sse-page</a> (SSE)</li>
  <li><a href="/slow-page">/slow-page</a> (3s slow body)</li>
  <li><a href="/api-page">/api-page</a> (500)</li>
  <li><a href="/popup">/popup</a></li>
  <li><a href="/ws-page">/ws-page</a> (WebSocket frames)</li>
  <li><a href="/download-page">/download-page</a> · <a href="/huge-page">/huge-page</a></li>
  <li><a href="/csp">/csp</a> (style-src 'self')</li>
  <li><a href="/zero-root">/zero-root</a> (body height:0 + fixed layout)</li>
</ul>`,
)

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)
  const route = url.pathname
  if (route === '/') return html(res, indexPage)
  if (route === '/chat') return html(res, chat(url.searchParams.get('fast') === '1', url.searchParams.get('never') === '1'))
  if (route === '/spa' || route === '/spa/next') return html(res, spa)
  if (route === '/sse-page') return html(res, ssePage)
  if (route === '/slow-page') return html(res, slowPage)
  if (route === '/api-page') return html(res, apiPage)
  if (route === '/popup') return html(res, popupPage)
  if (route === '/popup-target') return html(res, page('Popup Target', '<h1>Popup Target</h1>'))
  if (route === '/ws-page') return html(res, wsPage)
  if (route === '/download-page') return html(res, downloadPage)
  if (route === '/huge-page') return html(res, hugePage)
  if (route === '/zero-root') return html(res, zeroRootPage)
  if (route === '/csp') {
    return html(res, cspPage, {
      'content-security-policy': "default-src 'self'; style-src 'self'; script-src 'self' 'unsafe-inline'",
    })
  }
  if (route === '/sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    let count = 0
    const timer = setInterval(() => {
      count += 1
      res.write(`data: tick ${count}\n\n`)
      if (count >= 40) {
        clearInterval(timer)
        res.end()
      }
    }, 500)
    req.on('close', () => clearInterval(timer))
    return
  }
  if (route === '/slow') {
    res.writeHead(200, { 'content-type': 'application/json', ...NO_STORE })
    // 先 flush 响应头和一段 body：模拟“响应已到、body 慢”，覆盖 STREAM_GRACE 排除分支。
    res.flushHeaders()
    res.write('{"ok":')
    setTimeout(() => res.end('true}'), 3000)
    return
  }
  if (route === '/api-status') {
    const code = Number(url.searchParams.get('code') || 500)
    res.writeHead(Number.isFinite(code) ? code : 500, { 'content-type': 'application/json', ...NO_STORE })
    res.end(JSON.stringify({ code }))
    return
  }
  if (route === '/download') {
    const body = Buffer.from('browser fixture download\n'.repeat(64))
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="fixture-download.txt"',
      'content-length': String(body.byteLength),
      ...NO_STORE,
    })
    res.end(body)
    return
  }
  if (route === '/download-huge') {
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-disposition': 'attachment; filename="huge-fixture.bin"',
      'content-length': String(300 * 1024 * 1024),
      ...NO_STORE,
    })
    res.end('x')
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('not found')
})

server.on('upgrade', (req, socket) => {
  if (!req.url?.startsWith('/ws')) {
    socket.destroy()
    return
  }
  const key = req.headers['sec-websocket-key']
  if (!key) {
    socket.destroy()
    return
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  let count = 0
  const timer = setInterval(() => {
    if (count >= 20) {
      clearInterval(timer)
      socket.end()
      return
    }
    const payload = Buffer.from(`tick ${count}`)
    socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]))
    count += 1
  }, 200)
  socket.on('close', () => clearInterval(timer))
  socket.on('error', () => clearInterval(timer))
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[fixture] http://127.0.0.1:${PORT}/`)
})
