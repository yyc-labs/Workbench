import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    removeItem: (key) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
  }
}

const listeners = new Map()
globalThis.window = {
  localStorage: createMemoryStorage(),
  addEventListener: (type, listener) => {
    const set = listeners.get(type) ?? new Set()
    set.add(listener)
    listeners.set(type, set)
  },
  removeEventListener: (type, listener) => {
    listeners.get(type)?.delete(listener)
  },
  dispatchEvent: (event) => {
    for (const listener of listeners.get(event.type) ?? []) listener(event)
    return true
  },
}

const { MARKDOWN_LINK_OPEN_MODE_DEFAULT, normalizeMarkdownLinkOpenMode, readMarkdownLinkOpenMode, saveMarkdownLinkOpenMode, subscribeMarkdownLinkOpenMode } = loadTsModule('src/core/renderer/pages/code/code.markdownLinkOpenMode.ts')

test('默认打开方式为 workspace，非法值归一化为默认', () => {
  window.localStorage.clear()
  assert.equal(MARKDOWN_LINK_OPEN_MODE_DEFAULT, 'workspace')
  assert.equal(readMarkdownLinkOpenMode(), 'workspace')
  assert.equal(normalizeMarkdownLinkOpenMode('content-area'), 'content-area')
  assert.equal(normalizeMarkdownLinkOpenMode('workspace-replace-last'), 'workspace-replace-last')
  assert.equal(normalizeMarkdownLinkOpenMode('unknown'), 'workspace')
  assert.equal(normalizeMarkdownLinkOpenMode(null), 'workspace')
})

test('保存 content-area 后全局读取保持记忆，恢复默认时清理存储', () => {
  window.localStorage.clear()
  assert.equal(saveMarkdownLinkOpenMode('content-area'), 'content-area')
  assert.equal(readMarkdownLinkOpenMode(), 'content-area')
  assert.equal(window.localStorage.getItem('app:markdown-link-open-mode'), 'content-area')

  assert.equal(saveMarkdownLinkOpenMode('workspace-replace-last'), 'workspace-replace-last')
  assert.equal(readMarkdownLinkOpenMode(), 'workspace-replace-last')
  assert.equal(window.localStorage.getItem('app:markdown-link-open-mode'), 'workspace-replace-last')

  assert.equal(saveMarkdownLinkOpenMode('workspace'), 'workspace')
  assert.equal(readMarkdownLinkOpenMode(), 'workspace')
  assert.equal(window.localStorage.getItem('app:markdown-link-open-mode'), null)
})

test('保存与跨窗口 storage 变更都会通知订阅者', () => {
  window.localStorage.clear()
  let notified = 0
  const unsubscribe = subscribeMarkdownLinkOpenMode(() => {
    notified += 1
  })

  saveMarkdownLinkOpenMode('content-area')
  assert.equal(notified, 1)
  window.dispatchEvent({ type: 'storage', key: 'app:markdown-link-open-mode' })
  assert.equal(notified, 2)
  window.dispatchEvent({ type: 'storage', key: 'other-key' })
  assert.equal(notified, 2)

  unsubscribe()
  saveMarkdownLinkOpenMode('workspace')
  assert.equal(notified, 2)
})
