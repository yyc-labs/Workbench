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

/**
 * 上传验收页：把真实站点上的两种文件输入形态搬进本地，避免再拿别人的网站做上传测试。
 * - 拖拽框：`span[role=button]` 里包隐藏 `input[type=file]`，change 后**清空原生 input**
 *   （ByteDance 的 atsx-upload 就是这样，所以回执不能只靠 `input.files`）。
 * - 原生 `input[type=file][multiple]`：保留 files，覆盖「读得到就报真名」的分支。
 */
const uploadPage = page(
  'Upload Fixture',
  `<h1>Upload Fixture</h1>
<section data-form-field-id="attachment_resume">
  <label class="field-label" for="resume-input">简历附件</label>
  <span class="upload-box" role="button" tabindex="0">将你的简历拖拽至此处 <span class="pick" role="button">选择文件</span>
    <input id="resume-input" type="file" accept=".pdf,.doc,.docx" hidden />
  </span>
  <p id="resume-state">(empty)</p>
</section>
<section data-form-field-id="attachment_plain">
  <label class="field-label" for="plain-input">作品附件</label>
  <input id="plain-input" type="file" multiple accept=".pdf,.doc" />
  <p id="plain-state">(empty)</p>
</section>
<script>
const describe = (input) => Array.from(input.files || []).map((file) => file.name + ' (' + file.size + ' B)').join(', ') || '(empty)';
const resumeInput = document.getElementById('resume-input');
resumeInput.addEventListener('change', () => {
  document.getElementById('resume-state').textContent = 'received: ' + describe(resumeInput);
  resumeInput.value = '';
});
const plainInput = document.getElementById('plain-input');
plainInput.addEventListener('change', () => {
  document.getElementById('plain-state').textContent = 'received: ' + describe(plainInput);
});
</script>`,
)

/**
 * 表单验收页：把「label 落在深层字段容器里」的形态搬进本地（对齐真实工作台表单）。
 * 控件到 `[data-form-field-id]` 祖先隔了 7 层 wrapper —— 早先目标名解析只往上扫 6 层，
 * 在这页上 click/fill 摘要会全部丢目标名；修好后应能拿到 `学校名称* / 学历类型* / 添加`。
 * 右侧下拉默认折叠，点字段容器展并渲染 option，用来验收 click 摘要 + option ref。
 */
const formPage = page(
  'Form Fixture',
  `<h1>Form Fixture</h1>
<section data-form-field-id="candidate_name">
  <div class="field-label">姓名</div>
  <input id="name-input" type="text" />
</section>
<section data-form-field-id="school" data-form-field-i18n-name="学校名称">
  <div class="field-label">学校名称*</div>
  <div><div><div><div><div><div><div>
    <input id="school-input" type="text" />
  </div></div></div></div></div></div></div>
</section>
<section data-form-field-id="education_type" data-form-field-i18n-name="学历类型">
  <div class="field-label">学历类型*</div>
  <div class="select-box" id="education-selector">
    <div><div><div><div><div><div>
      <input id="education-input" type="search" role="combobox" autocomplete="off" readonly />
    </div></div></div></div></div></div>
  </div>
  <div id="education-menu" hidden>
    <div role="option">统招全日制</div>
    <div role="option">自考</div>
  </div>
</section>
<button id="add-experience" type="button">添加</button>
<p id="form-state">school: (empty)</p>
<script>
document.getElementById('school-input').addEventListener('input', (event) => {
  document.getElementById('form-state').textContent = 'school: ' + (event.target.value || '(empty)');
});
document.getElementById('education-selector').addEventListener('click', () => {
  const menu = document.getElementById('education-menu');
  menu.hidden = !menu.hidden;
});
document.getElementById('education-menu').addEventListener('click', (event) => {
  const picked = event.target.closest('[role="option"]');
  if (!picked) return;
  document.getElementById('education-menu').hidden = true;
  document.getElementById('education-selector').dataset.value = picked.textContent;
  document.getElementById('education-selector').append(picked.textContent + ' ');
});
</script>`,
)

/**
 * 自定义下拉验收页：两种真站形态搬进本地。
 * - 选中后只把值写在容器的 `data-value` + 展示文本上，`input.value` 始终不回写
 *   （`mode:"form"` 靠展示文本读出选中值，并标 `(from display text)`）。
 * - 输入框自己 stopPropagation：点它没有任何变化，点外层容器才展开
 *   （复现「首点无效」→ 兜底换祖先容器再点一次）。
 *
 * 类名故意取 `combo__*`：不能落在旧版写死的 `[class*="select__selector"]` 上，
 * 否则旧逻辑也能读到值，就验不出「读不出来」这个坑了。
 */
const comboPage = page(
  'Combo Fixture',
  `<style>
.combo__control { display: flex; gap: 6px; align-items: center; width: 240px; padding: 6px; border: 1px solid #ccc; }
.combo__display { flex: 1; }
.combo__entry input { width: 60px; }
.combo__menu { width: 240px; border: 1px solid #ccc; }
</style>
<h1>Combo Fixture</h1>
<section data-form-field-id="city" data-form-field-i18n-name="意向城市">
  <div class="field-label">意向城市*</div>
  <div class="combo">
    <div class="combo__control" id="city-selector">
      <span class="combo__display" id="city-selection">请选择</span>
      <span class="combo__entry"><input id="city-input" type="search" role="combobox" aria-haspopup="listbox" aria-expanded="false" readonly /></span>
    </div>
    <div class="combo__menu" id="city-dropdown" hidden>
      <div class="combo__option" role="option">深圳</div>
      <div class="combo__option" role="option">广州</div>
    </div>
  </div>
</section>
<p id="combo-state">city: (empty)</p>
<script>
const selector = document.getElementById('city-selector');
const input = document.getElementById('city-input');
const dropdown = document.getElementById('city-dropdown');
const selection = document.getElementById('city-selection');
// 点输入框自己什么都不做（也不向上冒泡）：只有点外层 selector 才展开。
input.addEventListener('click', (event) => { event.stopPropagation(); });
selector.addEventListener('click', () => {
  const open = dropdown.hidden;
  dropdown.hidden = !open;
  input.setAttribute('aria-expanded', open ? 'true' : 'false');
});
dropdown.addEventListener('click', (event) => {
  const picked = event.target.closest('[role="option"]');
  if (!picked) return;
  dropdown.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  selection.textContent = picked.textContent;
  // 选中值只落在容器属性和展示文本上，input.value 保持为空（真站常见）。
  selector.setAttribute('data-value', picked.textContent);
  document.getElementById('combo-state').textContent = 'city: ' + picked.textContent;
});
</script>`,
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
  <li><a href="/upload">/upload</a> (隐藏 file input + 会清空 input 的拖拽框)</li>
  <li><a href="/form">/form</a> (深层字段容器 label + 可展开下拉)</li>
  <li><a href="/combo">/combo</a> (自定义下拉：选中值不回写 input + 首点无效)</li>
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
  if (route === '/upload') return html(res, uploadPage)
  if (route === '/form') return html(res, formPage)
  if (route === '/combo') return html(res, comboPage)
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
