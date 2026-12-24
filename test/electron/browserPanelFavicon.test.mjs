import assert from 'node:assert/strict'
import Module from 'node:module'
import test, { after } from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const fetched = []
let responder = () => ({ ok: false, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0), text: async () => '' })

const electronStub = {
  net: {
    fetch: async (url) => {
      fetched.push(url)
      return responder(url)
    },
  },
  session: {
    fromPartition: () => ({}),
  },
}
const userAgentStub = { getBrowserUserAgentIdentity: () => ({ userAgent: 'Chrome/140.0.0.0' }) }

const originalModuleLoad = Module._load
Module._load = function loadWithStubs(request, parent, isMain) {
  if (request === 'electron') return electronStub
  if (request.includes('browser-user-agent')) return userAgentStub
  return originalModuleLoad.call(this, request, parent, isMain)
}
after(() => {
  Module._load = originalModuleLoad
})

const { fetchBrowserFaviconDataUrl } = loadTsModule('src/core/electron/main/browser-panel/browser-favicon-service.ts')

function imageResponse(contentType, text) {
  const buffer = Buffer.from(text)
  return {
    ok: true,
    headers: new Map([['content-type', contentType]]),
    arrayBuffer: async () => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
    text: async () => text,
  }
}

test('fetchBrowserFaviconDataUrl 拒绝非 http(s) 地址', async () => {
  assert.equal(await fetchBrowserFaviconDataUrl('file:///C:/a.html'), null)
  assert.equal(await fetchBrowserFaviconDataUrl('javascript:alert(1)'), null)
  assert.equal(fetched.length, 0)
})

test('fetchBrowserFaviconDataUrl 先取 /favicon.ico 并按 origin 缓存', async () => {
  fetched.length = 0
  responder = (url) => (url.endsWith('/favicon.ico') ? imageResponse('image/png; charset=utf-8', 'ICO') : { ok: false })

  const first = await fetchBrowserFaviconDataUrl('https://www.zhipin.com/web/geek/jobs?ka=header-jobs')
  assert.equal(first, `data:image/png;base64,${Buffer.from('ICO').toString('base64')}`)
  assert.deepEqual(fetched, ['https://www.zhipin.com/favicon.ico'])

  assert.equal(await fetchBrowserFaviconDataUrl('https://www.zhipin.com/other'), first)
  assert.equal(fetched.length, 1)
})

test('favicon.ico 不可用时从首页 link rel=icon 解析', async () => {
  fetched.length = 0
  responder = (url) => {
    if (url.endsWith('/favicon.ico')) return { ok: false }
    if (url === 'https://example.cn') {
      return { ok: true, headers: new Map(), text: async () => '<html><head><link rel="shortcut icon" href="/static/icon.svg"></head></html>' }
    }
    if (url === 'https://example.cn/static/icon.svg') return imageResponse('image/svg+xml', '<svg/>')
    return { ok: false }
  }

  const icon = await fetchBrowserFaviconDataUrl('https://example.cn/page')
  assert.equal(icon, `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`)
  assert.deepEqual(fetched, ['https://example.cn/favicon.ico', 'https://example.cn', 'https://example.cn/static/icon.svg'])
})
