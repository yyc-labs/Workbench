import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { collectBrowserSnapshotIndex } = loadTsModule('src/core/electron/main/browser-agent/snapshot-script.ts')

function createElement(tag, options = {}) {
  const { text = '', attrs = {}, width = 100, height = 20, style = {}, children = [], value = '', href = '' } = options
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    children,
    innerText: text,
    textContent: text,
    value,
    href,
    disabled: false,
    __width: width,
    __height: height,
    __style: { display: 'block', visibility: 'visible', opacity: '1', overflow: 'visible', ...style },
    attributes: new Map(Object.entries(attrs).map(([key, entry]) => [key, String(entry)])),
    getAttribute(name) {
      return node.attributes.has(name) ? node.attributes.get(name) : null
    },
    setAttribute(name, next) {
      node.attributes.set(name, String(next))
    },
    removeAttribute(name) {
      node.attributes.delete(name)
    },
    getBoundingClientRect() {
      return { width: node.__width, height: node.__height }
    },
  }
  return node
}

function createDocument(body) {
  const all = []
  const visit = (node) => {
    all.push(node)
    for (const child of node.children) visit(child)
  }
  visit(body)
  return {
    body,
    documentElement: body,
    title: 'Fake Page',
    getElementsByTagName: () => all,
    querySelectorAll: (selector) => (selector === '[data-agent-ref]' ? all.filter((node) => node.getAttribute('data-agent-ref')) : []),
    getElementById: () => null,
  }
}

function installDom(body) {
  globalThis.document = createDocument(body)
  globalThis.location = { href: 'https://example.test/page' }
  globalThis.getComputedStyle = (node) => node.__style
}

function cleanupDom() {
  delete globalThis.document
  delete globalThis.location
  delete globalThis.getComputedStyle
}

test('indexes visible interactive nodes and gives them refs', (t) => {
  t.after(cleanupDom)
  const heading = createElement('h1', { text: 'Chat Fixture', width: 200, height: 40 })
  const button = createElement('button', { text: 'Send', width: 80, height: 30 })
  installDom(createElement('body', { width: 800, height: 600, children: [heading, button] }))

  const payload = collectBrowserSnapshotIndex()
  assert.equal(payload.captureTruncated, false)
  assert.ok(payload.indexedNodes >= 2, `expected >= 2 indexed nodes, got ${payload.indexedNodes}`)
  const buttonNode = payload.nodes.find((node) => node.role === 'button')
  assert.ok(buttonNode, 'button should be indexed')
  assert.match(buttonNode.ref, /^e\d+$/)
})

// 回归：chat.deepseek.com 这类 `body{height:0}` + fixed 容器的站点，早期版本在根节点就被可见性门控挡掉
// （scannedNodes=1、indexedNodes=0），模型拿不到任何 [eN]。
test('keeps indexing when body and root wrapper have zero height', (t) => {
  t.after(cleanupDom)
  const textarea = createElement('textarea', { attrs: { placeholder: '给 DeepSeek 发送消息' }, width: 300, height: 60 })
  const send = createElement('button', { text: '发送', width: 40, height: 40 })
  const fixedLayout = createElement('div', { width: 386, height: 703, children: [textarea, send] })
  const root = createElement('div', { attrs: { id: 'root' }, width: 386, height: 0, children: [fixedLayout] })
  installDom(createElement('body', { width: 386, height: 0, style: { overflow: 'hidden' }, children: [root] }))

  const payload = collectBrowserSnapshotIndex()
  assert.equal(payload.captureTruncated, false)
  assert.ok(payload.indexedNodes >= 2, `expected >= 2 indexed nodes, got ${payload.indexedNodes}`)
  const roles = payload.nodes.map((node) => node.role)
  assert.ok(roles.includes('textbox'), `expected textbox role, got ${roles.join(',')}`)
  assert.ok(roles.includes('button'), `expected button role, got ${roles.join(',')}`)
  for (const node of payload.nodes.filter((entry) => entry.ref)) assert.match(node.ref, /^e\d+$/)
})

test('does not index (or descend into) hard-hidden subtrees', (t) => {
  t.after(cleanupDom)
  const button = createElement('button', { text: 'Send', width: 80, height: 30 })
  installDom(createElement('body', { width: 800, height: 600, style: { display: 'none' }, children: [button] }))

  const payload = collectBrowserSnapshotIndex()
  assert.equal(payload.indexedNodes, 0)
  assert.equal(payload.scannedNodes, 1)
})

test('reuses existing data-agent-ref so refs survive consecutive snapshots', (t) => {
  t.after(cleanupDom)
  const button = createElement('button', { text: 'Send', attrs: { 'data-agent-ref': 'e3' }, width: 80, height: 30 })
  installDom(createElement('body', { width: 800, height: 600, children: [button] }))

  const payload = collectBrowserSnapshotIndex()
  const buttonNode = payload.nodes.find((node) => node.role === 'button')
  assert.equal(buttonNode.ref, 'e3')
})

// 回归：`ul > li > a` 这种最常见结构，li 是 TEXT_TAGS，早期直接用 text 节点结束子树，
// 导致列表里的链接、按钮永远拿不到 ref。
test('descends into list items so links get refs', (t) => {
  t.after(cleanupDom)
  const link = createElement('a', { text: '/chat', attrs: { href: '/chat' }, href: 'https://example.test/chat', width: 60, height: 16 })
  const item = createElement('li', { text: '/chat', width: 200, height: 20, children: [link] })
  const list = createElement('ul', { width: 300, height: 40, children: [item] })
  installDom(createElement('body', { width: 800, height: 600, children: [list] }))

  const payload = collectBrowserSnapshotIndex()
  const linkNode = payload.nodes.find((node) => node.role === 'link')
  assert.ok(linkNode, `link inside li should be indexed, got roles: ${payload.nodes.map((node) => node.role).join(',')}`)
  assert.match(linkNode.ref, /^e\d+$/)
  assert.equal(linkNode.href, 'https://example.test/chat')
})

test('keeps the text shortcut for containers without interactive descendants', (t) => {
  t.after(cleanupDom)
  const item = createElement('li', { text: 'plain item', width: 200, height: 20 })
  const list = createElement('ul', { width: 300, height: 40, children: [item] })
  installDom(createElement('body', { width: 800, height: 600, children: [list] }))

  const payload = collectBrowserSnapshotIndex()
  const textNode = payload.nodes.find((node) => node.role === 'text' && node.text === 'plain item')
  assert.ok(textNode, `expected a text node for the li, got roles: ${payload.nodes.map((node) => node.role).join(',')}`)
})
