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
