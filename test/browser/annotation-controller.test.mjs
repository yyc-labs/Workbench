import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createBrowserAnnotationController } = loadTsModule('src/core/electron/main/browser-panel/annotation-controller.ts')

function createHarness() {
  const events = []
  const controller = createBrowserAnnotationController({
    getWebContents: () => ({ isDestroyed: () => false, executeJavaScript: async () => 'ready' }),
    getTabInfo: () => ({ url: 'https://example.com/docs', title: 'Docs' }),
    emit: (channel, payload) => events.push({ channel, payload }),
  })
  return { controller, events }
}

const basePayload = { selector: 'main > p', tag: 'p', text: 'hello world', rect: { x: 10, y: 20, width: 80, height: 24 } }

test('submit 归一化后用主进程记录的 url/title 补齐标注', () => {
  const { controller, events } = createHarness()
  const created = controller.submit('tab-1', { ...basePayload, id: 'ann-1', note: '  第一条  ' })
  assert.ok(created)
  assert.equal(created.tabId, 'tab-1')
  assert.equal(created.url, 'https://example.com/docs')
  assert.equal(created.note, '第一条')
  assert.equal(controller.list('tab-1').length, 1)
  assert.ok(events.some((event) => event.payload.type === 'created'))
})

test('updateNote 只改备注并广播 updated，不改元素信息', () => {
  const { controller, events } = createHarness()
  controller.submit('tab-1', { ...basePayload, id: 'ann-1', note: 'old' })
  const updated = controller.updateNote('tab-1', { id: 'ann-1', note: '  新的   备注  ' })
  assert.ok(updated)
  assert.equal(updated.note, '新的 备注')
  assert.equal(updated.selector, basePayload.selector)
  assert.equal(updated.text, basePayload.text)
  assert.equal(controller.list('tab-1')[0].note, '新的 备注')
  const last = events[events.length - 1]
  assert.equal(last.payload.type, 'updated')
  assert.equal(last.payload.annotation.note, '新的 备注')
})

test('updateNote 允许清空备注，未知 id / 未知标签返回 null', () => {
  const { controller } = createHarness()
  controller.submit('tab-1', { ...basePayload, id: 'ann-1', note: 'old' })
  const cleared = controller.updateNote('tab-1', { id: 'ann-1', note: '   ' })
  assert.equal(cleared.note, '')
  assert.equal(controller.updateNote('tab-1', { id: 'missing', note: 'x' }), null)
  assert.equal(controller.updateNote('tab-2', { id: 'ann-1', note: 'x' }), null)
})

test('remove 删除后列表同步，导航会清空该标签的标注', () => {
  const { controller } = createHarness()
  controller.submit('tab-1', { ...basePayload, id: 'ann-1', note: 'a' })
  controller.submit('tab-1', { ...basePayload, id: 'ann-2', note: 'b' })
  void controller.remove('tab-1', 'ann-1')
  assert.deepEqual(
    controller.list('tab-1').map((item) => item.id),
    ['ann-2'],
  )
  controller.handleNavigated('tab-1')
  assert.equal(controller.list('tab-1').length, 0)
})