import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { annotationToContextNote, appendAnnotationsToContextNote, browserTabIdFromContextNote, browserTabToContextNote, browserUrlFromContextNote } = loadTsModule('src/core/renderer/lib/browserAnnotationContext.ts')

const tab = { id: 'tab-abc', url: 'https://example.com/docs', title: 'Docs' }

test('browserTabToContextNote 带上 tabId 与地址，Agent 可直接按它操作', () => {
  const note = browserTabToContextNote(tab)
  assert.equal(note.id, 'tab:tab-abc')
  assert.equal(note.kind, 'browser-tab')
  assert.equal(note.title, 'Docs')
  assert.match(note.text, /^URL: https:\/\/example\.com\/docs$/m)
  assert.match(note.text, /^tabId: tab-abc$/m)
})

test('browserTabIdFromContextNote 优先读 id 前缀，其次读正文', () => {
  const note = browserTabToContextNote(tab)
  assert.equal(browserTabIdFromContextNote(note), 'tab-abc')
  assert.equal(
    browserTabIdFromContextNote({
      id: 'manual-note',
      kind: 'browser-tab',
      title: 'Docs',
      text: 'URL: https://example.com/docs\ntabId: tab-xyz',
    }),
    'tab-xyz',
  )
  assert.equal(browserTabIdFromContextNote({ id: 'annotation:1', kind: 'browser-annotation', title: 'x', text: 'y' }), null)
})

test('browserUrlFromContextNote 只回放真实地址', () => {
  assert.equal(browserUrlFromContextNote(browserTabToContextNote(tab)), 'https://example.com/docs')
  assert.equal(browserUrlFromContextNote({ id: 'x', kind: 'browser-tab', title: 'blank', text: 'URL: (blank tab)\ntabId: t1' }), null)
  assert.equal(browserUrlFromContextNote({ id: 'x', kind: 'browser-tab', title: 'js', text: 'URL: javascript:alert(1)' }), null)
})

test('appendAnnotationsToContextNote 把该标签已有的标注并进备注', () => {
  const note = browserTabToContextNote(tab)
  const enriched = appendAnnotationsToContextNote(note, [
    {
      id: 'ann-1',
      tabId: 'tab-abc',
      url: 'https://example.com/docs',
      title: 'Docs',
      note: '把这段文案改短',
      selector: 'main > h1',
      text: 'Docs',
      tag: 'h1',
      rect: { x: 0, y: 0, width: 100, height: 40 },
      createdAt: 1,
    },
  ])
  assert.match(enriched.text, /Annotations on this tab \(1, the user marked these spots\):/)
  assert.match(enriched.text, /1\. main > h1 — "把这段文案改短"/)
  // 没有标注时不改写正文。
  assert.equal(appendAnnotationsToContextNote(note, []).text, note.text)
  // 只对浏览器标签生效。
  const annotationNote = annotationToContextNote({ id: 'a', tabId: 't', url: '', title: '', note: 'x', selector: 'p', text: '', tag: 'p', rect: { x: 0, y: 0, width: 0, height: 0 }, createdAt: 1 })
  assert.equal(appendAnnotationsToContextNote(annotationNote, []).text, annotationNote.text)
})

test('annotationToContextNote 把页面与元素定位信息交给 Agent', () => {
  const note = annotationToContextNote({
    id: 'ann-1',
    tabId: 'tab-abc',
    url: 'https://example.com/docs',
    title: 'Docs',
    note: '把按钮文案改成保存草稿',
    selector: 'main > button:nth-of-type(2)',
    text: '保存',
    tag: 'button',
    rect: { x: 10, y: 20, width: 80, height: 30 },
    createdAt: 1,
  })
  assert.equal(note.kind, 'browser-annotation')
  assert.equal(note.title, '把按钮文案改成保存草稿')
  assert.match(note.text, /^Page: Docs \(example\.com\)$/m)
  assert.match(note.text, /^Element: main > button:nth-of-type\(2\)$/m)
  assert.match(note.text, /^User note: 把按钮文案改成保存草稿$/m)
})