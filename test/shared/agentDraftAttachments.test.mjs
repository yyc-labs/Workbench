import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { readAgentComposerAttachmentsDraft, writeAgentComposerAttachmentsDraft, clearAgentComposerAttachmentsDraft } = loadTsModule('src/core/renderer/hooks/useAgentDraft.ts')

function installMemoryStorage() {
  const store = new Map()
  globalThis.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  }
  return store
}

function image(id, dataUrl) {
  return { id, name: `${id}.png`, mimeType: 'image/png', width: 100, height: 80, dataUrl }
}

function fileAttachment(id) {
  return { id, name: `${id}.html`, path: `C:/project/${id}.html`, relativePath: `${id}.html`, size: 12 }
}

test('draft attachments round-trip images and file references', () => {
  installMemoryStorage()
  const key = 'project:thread'
  writeAgentComposerAttachmentsDraft(key, [image('a', 'data:image/png;base64,AAAA')], [fileAttachment('f1')])

  const draft = readAgentComposerAttachmentsDraft(key)
  assert.equal(draft.attachments.length, 1)
  assert.deepEqual(draft.attachments[0], { id: 'a', name: 'a.png', mimeType: 'image/png', width: 100, height: 80, dataUrl: 'data:image/png;base64,AAAA' })
  assert.deepEqual(draft.files, [fileAttachment('f1')])
})

test('oversized images stay in memory only, files still persist', () => {
  const store = installMemoryStorage()
  const key = 'project:thread'
  const huge = `data:image/png;base64,${'A'.repeat(2_100_000)}`
  writeAgentComposerAttachmentsDraft(key, [image('big', huge), image('ok', 'data:image/png;base64,BBBB')], [fileAttachment('f1')])

  const draft = readAgentComposerAttachmentsDraft(key)
  assert.deepEqual(
    draft.attachments.map((item) => item.id),
    ['ok'],
  )
  assert.equal([...store.keys()].filter((item) => item.includes('-image:')).length, 1)
})

test('removing an image cleans its stored payload and clearing removes everything', () => {
  const store = installMemoryStorage()
  const key = 'project:thread'
  writeAgentComposerAttachmentsDraft(key, [image('a', 'data:image/png;base64,AAAA'), image('b', 'data:image/png;base64,BBBB')], [])
  writeAgentComposerAttachmentsDraft(key, [image('b', 'data:image/png;base64,BBBB')], [])
  assert.equal([...store.keys()].filter((item) => item.includes('-image:')).length, 1)

  clearAgentComposerAttachmentsDraft(key)
  assert.equal([...store.keys()].filter((item) => item.includes('agent-composer-attachment')).length, 0)
  assert.deepEqual(readAgentComposerAttachmentsDraft(key), { attachments: [], files: [] })
})

test('drafts are isolated per composer key', () => {
  installMemoryStorage()
  writeAgentComposerAttachmentsDraft('p1:new', [image('a', 'data:image/png;base64,AAAA')], [])
  assert.equal(readAgentComposerAttachmentsDraft('p1:thread-2').attachments.length, 0)
  assert.equal(readAgentComposerAttachmentsDraft('p1:new').attachments.length, 1)
})
