import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const {
  BROWSER_PANEL_ANNOTATION_NOTE_MAX,
  BROWSER_PANEL_ANNOTATION_TEXT_MAX,
  browserAnnotationLabel,
  buildBrowserPanelAnnotationContext,
  normalizeBrowserPanelAnnotation,
} = loadTsModule('src/core/shared/browserPanel/annotation.ts')

const basePayload = {
  id: 'ann-1',
  selector: 'main > section:nth-of-type(2) > button',
  tag: 'BUTTON',
  text: '  保存   并关闭 ',
  note: '把这里的按钮文案改成「保存草稿」',
  rect: { x: 120.4, y: 88.6, width: 96.2, height: 32.4 },
  url: 'https://example.com/docs',
  title: 'Docs',
  createdAt: 1_700_000_000_000,
}

test('normalizeBrowserPanelAnnotation 归一化页面上报的标注载荷', () => {
  const annotation = normalizeBrowserPanelAnnotation(basePayload, 'tab-1')
  assert.ok(annotation)
  assert.equal(annotation.tabId, 'tab-1')
  assert.equal(annotation.tag, 'button')
  assert.equal(annotation.text, '保存 并关闭')
  assert.deepEqual(annotation.rect, { x: 120, y: 89, width: 96, height: 32 })
  assert.equal(annotation.note, '把这里的按钮文案改成「保存草稿」')
})

test('normalizeBrowserPanelAnnotation 拒绝没有 id 或没有元素标识的载荷', () => {
  assert.equal(normalizeBrowserPanelAnnotation({ ...basePayload, id: '  ' }, 'tab-1'), null)
  assert.equal(normalizeBrowserPanelAnnotation({ ...basePayload, selector: '', tag: '' }, 'tab-1'), null)
  assert.equal(normalizeBrowserPanelAnnotation(basePayload, ''), null)
  assert.equal(normalizeBrowserPanelAnnotation(null, 'tab-1'), null)
})

test('normalizeBrowserPanelAnnotation 按上限截断备注与元素文本', () => {
  const annotation = normalizeBrowserPanelAnnotation(
    {
      ...basePayload,
      note: 'x'.repeat(BROWSER_PANEL_ANNOTATION_NOTE_MAX + 50),
      text: 'y'.repeat(BROWSER_PANEL_ANNOTATION_TEXT_MAX + 50),
    },
    'tab-1',
  )
  assert.ok(annotation)
  // 截断后额外带一个省略号。
  assert.equal(annotation.note.length, BROWSER_PANEL_ANNOTATION_NOTE_MAX + 1)
  assert.equal(annotation.text.length, BROWSER_PANEL_ANNOTATION_TEXT_MAX + 1)
})

test('normalizeBrowserPanelAnnotation 缺省字段回落到安全值', () => {
  const annotation = normalizeBrowserPanelAnnotation({ id: 'ann-2', tag: 'DIV' }, 'tab-1')
  assert.ok(annotation)
  assert.equal(annotation.selector, '')
  assert.equal(annotation.note, '')
  assert.equal(annotation.url, '')
  assert.deepEqual(annotation.rect, { x: 0, y: 0, width: 0, height: 0 })
  assert.ok(annotation.createdAt > 0)
})

test('browserAnnotationLabel 备注优先，其次元素文本与选择器', () => {
  const annotation = normalizeBrowserPanelAnnotation(basePayload, 'tab-1')
  assert.ok(annotation)
  assert.equal(browserAnnotationLabel(annotation), '把这里的按钮文案改成「保存草稿」')
  const withoutNote = { ...annotation, note: '' }
  assert.equal(browserAnnotationLabel(withoutNote), '保存 并关闭')
  const onlySelector = { ...withoutNote, text: '' }
  assert.equal(browserAnnotationLabel(onlySelector), basePayload.selector)
})

test('buildBrowserPanelAnnotationContext 输出 Agent 可复用的定位信息', () => {
  const annotation = normalizeBrowserPanelAnnotation(basePayload, 'tab-1')
  assert.ok(annotation)
  const text = buildBrowserPanelAnnotationContext(annotation)
  assert.match(text, /^URL: https:\/\/example\.com\/docs$/m)
  assert.match(text, /^Element: main > section:nth-of-type\(2\) > button$/m)
  assert.match(text, /^Tag: button$/m)
  assert.match(text, /^Element text: "保存 并关闭"$/m)
  assert.match(text, /^Page rect: x=120, y=89, 96×32$/m)
  assert.match(text, /^User note: 把这里的按钮文案改成「保存草稿」$/m)
})

test('buildBrowserPanelAnnotationContext 在只标了位置没写备注时明确说明', () => {
  const annotation = normalizeBrowserPanelAnnotation({ ...basePayload, note: '' }, 'tab-1')
  assert.ok(annotation)
  assert.match(buildBrowserPanelAnnotationContext(annotation), /User note: \(the user only marked this area, no comment\)/)
})