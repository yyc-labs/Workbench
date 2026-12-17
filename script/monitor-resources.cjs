#!/usr/bin/env node
/**
 * Workbench 资源监控服务
 *
 * 用法：node script/monitor-resources.cjs
 * 然后浏览器打开 http://127.0.0.1:18991
 *
 * 输入：环境变量 MONITOR_PORT 可改端口，默认 18991
 * 输出：本地 HTTP 服务，提供面板页面与 /api/metrics 进程数据
 *      仅监控 Workbench 本体（Electron 进程：主进程/渲染/GPU/工具进程），不统计 AI CLI、dev server 等外部进程
 *      指标：CPU 瞬时占用、工作集/私有内存、句柄数、线程数、运行时长，按进程与分类汇总
 * 失败：采集进程数据失败时接口返回 500 并在面板上提示；端口占用时打印明确错误
 * 停止：Ctrl+C
 * 回滚：删除本文件即可，不改动应用任何代码
 */

const http = require('node:http')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const PORT = Number(process.env.MONITOR_PORT || 18991)
const CACHE_MS = 900
/** 本脚本位于 <项目根>/script/，用它锚定本 Workbench 实例，避免混入其他 Electron 应用 */
const PROJECT_ROOT = path.resolve(__dirname, '..')

// 只抓 Workbench 本体的 Electron 进程；用主进程命令行锚定本仓库实例，避免混入其他 Electron 应用。
// 一次 CIM 拿到命令行、工作集/私有内存、CPU 累计时间（100ns）、句柄/线程、启动时间。
const PS = [
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;',
  '$root = $env:WB_PROJECT_ROOT;',
  '$procs = Get-CimInstance Win32_Process | Where-Object { $_.Name -match "^electron(\\.exe)?$" -and (($_.CommandLine -like "*$root*") -or ($_.CommandLine -match "--user-data-dir=.*workbench")) };',
  'if (-not $procs) { "[]"; exit }',
  'ConvertTo-Json -Compress -Depth 3 @($procs | ForEach-Object {',
  '  [PSCustomObject]@{',
  '    pid     = $_.ProcessId;',
  '    ppid    = $_.ParentProcessId;',
  '    name    = $_.Name;',
  '    cmd     = [string]$_.CommandLine;',
  '    ws      = [math]::Round($_.WorkingSetSize/1MB, 1);',
  '    priv    = [math]::Round($_.PrivatePageCount/1MB, 1);',
  '    cpu     = [math]::Round(($_.KernelModeTime + $_.UserModeTime)/1e7, 3);',
  '    handles = [int]$_.HandleCount;',
  '    threads = [int]$_.ThreadCount;',
  '    started = [string]$_.CreationDate',
  '  }',
  '})',
].join(' ')

function classify(p) {
  const c = p.cmd || ''
  if (c.includes('--type=gpu-process')) return 'GPU 进程'
  if (c.includes('--type=renderer')) return '页面渲染'
  if (c.includes('--type=utility')) return '工具进程'
  return '应用主进程'
}

/** 由 PowerShell 的 CreationDate（"20261215-143022.123456+480" 或 ISO）算运行时长秒数 */
function uptimeSeconds(started, nowMs) {
  if (!started) return 0
  let ms = Date.parse(started)
  if (!Number.isFinite(ms)) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(started)
    if (m) ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])
  }
  if (!Number.isFinite(ms)) return 0
  return Math.max(0, Math.round((nowMs - ms) / 1000))
}

let cache = { ts: 0, payload: null }

function collect() {
  const now = Date.now()
  if (cache.payload && now - cache.ts < CACHE_MS) return cache.payload

  let raw
  try {
    raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', PS], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15000,
      windowsHide: true,
      env: { ...process.env, WB_PROJECT_ROOT: PROJECT_ROOT },
    })
  } catch (e) {
    throw new Error('采集进程失败：' + (e.message || String(e)))
  }

  let arr
  try {
    const parsed = JSON.parse(raw.trim() || '[]')
    arr = Array.isArray(parsed) ? parsed : [parsed]
  } catch (e) {
    throw new Error('解析进程数据失败：' + e.message)
  }

  const procs = arr.map((p) => ({
    pid: p.pid,
    ppid: p.ppid,
    name: p.name,
    group: classify(p),
    cmd: (p.cmd || '').replace(/\s+/g, ' ').slice(0, 400),
    ws: p.ws || 0,
    priv: p.priv || 0,
    cpu: p.cpu || 0,
    handles: p.handles || 0,
    threads: p.threads || 0,
    uptime: uptimeSeconds(p.started, now),
  }))

  const groups = {}
  for (const p of procs) {
    if (!groups[p.group]) {
      groups[p.group] = { name: p.group, count: 0, ws: 0, priv: 0, cpu: 0, handles: 0, threads: 0 }
    }
    const g = groups[p.group]
    g.count += 1
    g.ws += p.ws
    g.priv += p.priv
    g.cpu += p.cpu
    g.handles += p.handles
    g.threads += p.threads
  }

  cache = { ts: now, payload: { ts: now, procs, groups: Object.values(groups) } }
  return cache.payload
}

const HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Workbench 资源监控</title>
<style>
  :root{ --bg:#f4f6fa; --panel:#ffffff; --line:#e2e7f0; --text:#1f2733; --muted:#6b7688; --blue:#3b6fe0; --green:#1a9e6e; --orange:#d9820b; }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;padding:20px}
  h1{font-size:18px;margin:0 0 4px}
  .sub{color:var(--muted);font-size:12px;margin-bottom:16px}
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin-bottom:16px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px 16px;box-shadow:0 1px 2px rgba(20,30,60,.04)}
  .card .k{color:var(--muted);font-size:12px}
  .card .v{font-size:24px;font-weight:700;margin-top:4px}
  .card .u{font-size:12px;color:var(--muted);font-weight:400}
  table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}
  th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
  th{color:var(--muted);font-size:12px;font-weight:600;background:#f7f9fc}
  tr:last-child td{border-bottom:none}
  td.num{text-align:right;font-variant-numeric:tabular-nums}
  .tag{display:inline-block;padding:2px 9px;border-radius:999px;font-size:11px;background:#eaf0ff;color:#3b6fe0}
  .tag.app{background:#e4f6ee;color:var(--green)}
  .tag.cli{background:#fff0dd;color:var(--orange)}
  .tag.dev{background:#efe9ff;color:#7c5bd6}
  .bar{height:5px;border-radius:3px;background:#eef1f7;overflow:hidden;margin-top:4px}
  .bar>i{display:block;height:100%;background:var(--blue)}
  .chartwrap{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 16px;margin-top:16px}
  .chartwrap h3{margin:0 0 8px;font-size:13px;color:var(--muted);font-weight:600}
  canvas{width:100%;height:150px;display:block}
  .legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:var(--muted);margin-top:6px}
  .legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:4px}
  .err{color:#d64545}
</style>
</head>
<body>
<h1>Workbench 资源监控</h1>
<div class="sub">每 1 秒刷新 · CPU 为两次采样的瞬时值 · 数据来自本机进程 · <span id="status">连接中…</span></div>
<div class="cards" id="cards"></div>
<table>
  <thead><tr><th>类别</th><th>PID</th><th>进程</th><th class="num">工作集 MB</th><th class="num">私有 MB</th><th class="num">CPU%</th><th class="num">句柄</th><th class="num">线程</th><th class="num">运行时长</th><th style="width:120px">内存占比</th></tr></thead>
  <tbody id="rows"></tbody>
</table>
<div class="chartwrap">
  <h3>最近 60 秒趋势（总量）</h3>
  <canvas id="chart" width="1000" height="150"></canvas>
  <div class="legend">
    <span><i style="background:#5b8cff"></i>CPU %</span>
    <span><i style="background:#43e0a0"></i>私有内存 MB</span>
  </div>
</div>
<script>
const prev = new Map();
const hist = [];
const MAXH = 60;

function tagClass(g){
  if(g==='应用主进程'||g==='GPU 进程'||g==='页面渲染'||g==='工具进程') return 'app';
  if(g.indexOf('AI CLI')>=0) return 'cli';
  if(g==='开发服务') return 'dev';
  return '';
}

function fmt(n){ return Number(n||0).toFixed(1); }
function fmtInt(n){ return Number(n||0).toLocaleString(); }
function fmtUptime(s){
  s = Number(s||0);
  if(s<60) return s+'s';
  if(s<3600) return Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s';
  return Math.floor(s/3600)+'h '+String(Math.floor(s%3600/60)).padStart(2,'0')+'m';
}

function render(d){
  const status = document.getElementById('status');
  status.textContent = '更新于 ' + new Date(d.ts).toLocaleTimeString();
  status.className = '';

  const cur = new Map();
  for(const p of d.procs) cur.set(p.pid, p.cpu);

  let totalCpu = 0;
  const rows = d.procs.map(p=>{
    let cpuPct = 0;
    if(prev.has(p.pid)){
      cpuPct = (p.cpu - prev.get(p.pid).cpu) / ((d.ts - prev.get(p.pid).ts)/1000) * 100;
      if(cpuPct<0) cpuPct=0;
    }
    totalCpu += cpuPct;
    return {p, cpuPct};
  }).sort((a,b)=>b.cpuPct-a.cpuPct);

  for(const k of prev.keys()) if(!cur.has(k)) prev.delete(k);
  for(const p of d.procs) prev.set(p.pid, {cpu:p.cpu, ts:d.ts});

  const maxPriv = Math.max(1, ...d.procs.map(p=>p.priv));
  document.getElementById('rows').innerHTML = rows.map(({p,cpuPct})=>
    '<tr>'+
      '<td><span class="tag '+tagClass(p.group)+'">'+p.group+'</span></td>'+
      '<td>'+p.pid+'</td>'+
      '<td>'+(p.name||'')+'</td>'+
      '<td class="num">'+fmt(p.ws)+'</td>'+
      '<td class="num">'+fmt(p.priv)+'</td>'+
      '<td class="num">'+fmt(cpuPct)+'</td>'+
      '<td class="num">'+fmtInt(p.handles)+'</td>'+
      '<td class="num">'+fmtInt(p.threads)+'</td>'+
      '<td class="num">'+fmtUptime(p.uptime)+'</td>'+
      '<td><div class="bar"><i style="width:'+(p.priv/maxPriv*100).toFixed(1)+'%"></i></div></td>'+
    '</tr>'
  ).join('');

  const appPriv = d.procs.reduce((s,p)=>s+p.priv,0);
  const appWs = d.procs.reduce((s,p)=>s+p.ws,0);
  const appHandles = d.procs.reduce((s,p)=>s+p.handles,0);
  const appThreads = d.procs.reduce((s,p)=>s+p.threads,0);
  document.getElementById('cards').innerHTML =
    card('Workbench 私有内存', fmt(appPriv), 'MB', d.procs.length+' 个进程')+
    card('Workbench 工作集', fmt(appWs), 'MB', '含共享内存')+
    card('CPU 瞬时合计', fmt(totalCpu), '%', '')+
    card('句柄 / 线程', fmtInt(appHandles)+' / '+fmtInt(appThreads), '', 'Workbench 全部进程');

  const totalPriv = d.procs.reduce((s,p)=>s+p.priv,0);
  hist.push({cpu:totalCpu, priv:totalPriv, t:d.ts});
  if(hist.length>MAXH) hist.shift();
  drawChart();
}

function card(k,v,u,note){
  return '<div class="card"><div class="k">'+k+'</div><div class="v">'+v+' <span class="u">'+u+'</span></div><div class="k" style="margin-top:2px">'+(note||'')+'</div></div>';
}

function drawChart(){
  const cv = document.getElementById('chart');
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  ctx.clearRect(0,0,W,H);
  if(hist.length<2) return;
  const maxCpu = Math.max(10, ...hist.map(h=>h.cpu));
  const maxPriv = Math.max(1, ...hist.map(h=>h.priv));
  const pad = 8;

  function line(get, max, color){
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    hist.forEach((h,i)=>{
      const x = pad + i*(W-2*pad)/(MAXH-1);
      const y = H-pad - (get(h)/max)*(H-2*pad);
      if(i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
    });
    ctx.stroke();
  }
  line(h=>h.cpu, maxCpu, '#5b8cff');
  line(h=>h.priv, maxPriv, '#43e0a0');

  ctx.fillStyle = '#6b7688';
  ctx.font = '11px sans-serif';
  ctx.fillText('CPU 峰值 '+maxCpu.toFixed(0)+'%', pad+2, 14);
  ctx.fillText('内存峰值 '+maxPriv.toFixed(0)+'MB', pad+2, 28);
}

async function tick(){
  try{
    const r = await fetch('/api/metrics', {cache:'no-store'});
    if(!r.ok) throw new Error('HTTP '+r.status);
    render(await r.json());
  }catch(e){
    const s = document.getElementById('status');
    s.textContent = '采集失败：'+e.message;
    s.className = 'err';
  }
}
setInterval(tick, 1000);
tick();
</script>
</body>
</html>`

const server = http.createServer((req, res) => {
  if (req.url === '/api/metrics') {
    try {
      const payload = collect()
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(payload))
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: e.message }))
    }
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  res.end(HTML)
})

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请先停止旧实例或设置 MONITOR_PORT 换端口。`)
  } else {
    console.error('服务启动失败：' + (e.message || String(e)))
  }
  process.exitCode = 1
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('资源监控已启动：http://127.0.0.1:' + PORT)
  console.log('按 Ctrl+C 停止')
})
