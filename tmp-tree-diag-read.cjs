// 临时诊断脚本：通过 CDP 读 renderer 的 localStorage 日志。定位完成后删除。
const http = require('http')
const WebSocket = require('ws')

const PORT = Number(process.env.CDP_PORT || 63298)
const KEY = 'workbench.tree.diag'
const mode = process.argv[2] || 'read'

function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, (res) => {
      let d = ''
      res.on('data', (c) => (d += c))
      res.on('end', () => resolve(JSON.parse(d)))
    }).on('error', reject)
  })
}

;(async () => {
  const targets = await getJson('/json/list')
  const page = targets.find((t) => t.type === 'page' && t.url.includes('localhost:24681'))
  if (!page) {
    console.error('NO PAGE TARGET', targets.map((t) => `${t.type}:${t.url}`))
    process.exit(1)
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pending = new Map()
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const myId = ++id
      pending.set(myId, resolve)
      ws.send(JSON.stringify({ id: myId, method, params }))
    })
  ws.on('open', async () => {
    const expression =
      mode === 'clear'
        ? `localStorage.removeItem('${KEY}'); 'cleared'`
        : `(localStorage.getItem('${KEY}') || '[]')`
    const res = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (mode === 'clear') {
      console.log('CLEARED')
    } else {
      const raw = res.result?.result?.value
      let arr = []
      try {
        arr = JSON.parse(raw)
      } catch {
        arr = []
      }
      console.log(`=== ${arr.length} entries ===`)
      console.log(arr.map((e) => JSON.stringify(e)).join('\n'))
    }
    ws.close()
    process.exit(0)
  })
  ws.on('error', (e) => {
    console.error('WS ERROR', e.message)
    process.exit(1)
  })
})()
