import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createCssInjector } = loadTsModule('src/core/electron/main/browser-agent/inject/injector.ts')

test('css injector keeps tab styles across navigation and persists origin styles', async () => {
  let styles = []
  let url = 'https://example.com/a'
  let keySeq = 0
  const webContents = {
    isDestroyed: () => false,
    insertCSS: async () => `key-${++keySeq}`,
    removeInsertedCSS: async () => undefined,
  }
  const injector = createCssInjector({
    getWebContents: () => webContents,
    getTabUrl: () => url,
    isAgentTab: () => true,
    getContentStyles: () => styles,
    updateContentStyles: (next) => {
      styles = next
    },
  })

  const tabStyle = await injector.apply({ tabId: 'tab-1', css: 'body { color: red }', scope: 'tab' })
  assert.equal(tabStyle.applied, true)
  assert.equal(tabStyle.scope, 'tab')

  const originStyle = await injector.apply({ tabId: 'tab-1', css: 'textarea { background: red }', scope: 'origin', description: 'red box' })
  assert.equal(originStyle.scope, 'origin')
  assert.equal(originStyle.origin, 'https://example.com')
  assert.equal(styles.length, 1)
  assert.equal(styles[0].description, 'red box')

  url = 'https://example.com/b'
  await injector.reapply('tab-1')
  const originRemoved = await injector.remove({ tabId: 'tab-1', styleId: originStyle.styleId })
  assert.equal(originRemoved.removed, 1)
  assert.equal(styles.length, 0)

  const tabRemoved = await injector.remove({ tabId: 'tab-1', styleId: tabStyle.styleId })
  assert.equal(tabRemoved.removed, 1)

  url = 'file:///C:/demo/index.html'
  await assert.rejects(
    () => injector.apply({ tabId: 'tab-1', css: 'a { color: red }', scope: 'origin' }),
    (error) => error.code === 'STYLE_LIMIT_REACHED',
  )
})

/**
 * 用户自己开的标签（owner=user）：注入必须带“已批准”许可位，否则拒绝；
 * 导航后只能重建对该标签已批准过的 tab 样式，不能把 origin 持久样式带过去。
 */
test('css injector gates user tabs behind explicit approval and scopes navigation reapply', async () => {
  let styles = []
  const url = 'https://example.com/a'
  let keySeq = 0
  let insertCount = 0
  const webContents = {
    isDestroyed: () => false,
    insertCSS: async () => {
      insertCount += 1
      return `key-${++keySeq}`
    },
    removeInsertedCSS: async () => undefined,
  }
  const injector = createCssInjector({
    getWebContents: () => webContents,
    getTabUrl: () => url,
    isAgentTab: (tabId) => tabId.startsWith('agent-'),
    getContentStyles: () => styles,
    updateContentStyles: (next) => {
      styles = next
    },
  })

  await assert.rejects(
    () => injector.apply({ tabId: 'user-1', css: 'textarea { border: 2px solid red }', scope: 'tab' }),
    (error) => error.code === 'ACTION_FAILED',
  )

  const applied = await injector.apply({ tabId: 'user-1', css: 'textarea { border: 2px solid red }', scope: 'tab', allowUserTab: true })
  assert.equal(applied.applied, true)
  assert.equal(insertCount, 1)

  // 同源 origin 持久样式（Agent 自己的站点样式）不应被带到用户标签上。
  styles = [{ id: 'origin-style', origin: 'https://example.com', css: 'body { color: red }', createdAt: Date.now() }]
  await injector.reapply('user-1')
  assert.equal(insertCount, 2, 'only the approved tab style is re-inserted for a user tab')

  const removed = await injector.remove({ tabId: 'user-1', styleId: applied.styleId })
  assert.equal(removed.removed, 1)

  // 没有在用户标签上用过样式的普通标签，导航时完全跳过。
  const before = insertCount
  await injector.reapply('user-2')
  assert.equal(insertCount, before)
})
