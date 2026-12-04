import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildEmptyMemoryDocument, MAX_MEMORY_ENTRY_BODY_CHARS, MAX_MEMORY_ENTRY_TITLE_CHARS, upsertMemoryEntry, validateMemoryEntry } = loadTsModule('src/core/shared/localAgent/memory.ts')

test('validateMemoryEntry trims and accepts a plain entry', () => {
  const result = validateMemoryEntry({ title: '  这个仓库用 pnpm  ', body: '原因：有 pnpm-lock.yaml\n' })
  assert.equal(result.ok, true)
  assert.equal(result.title, '这个仓库用 pnpm')
  assert.equal(result.body, '原因：有 pnpm-lock.yaml')
})

test('validateMemoryEntry accepts a title without a body', () => {
  const result = validateMemoryEntry({ title: '先跑 test 再跑 build' })
  assert.equal(result.ok, true)
  assert.equal(result.body, '')
})

test('validateMemoryEntry rejects an empty title', () => {
  const result = validateMemoryEntry({ title: '   ' })
  assert.equal(result.ok, false)
  assert.match(result.error, /title/)
})

test('validateMemoryEntry rejects a multi-line title', () => {
  // 标题是一条索引，换行会把它拆成两条记忆。
  const result = validateMemoryEntry({ title: '第一行\n第二行' })
  assert.equal(result.ok, false)
  assert.match(result.error, /title/)
})

test('validateMemoryEntry rejects over-long title and body', () => {
  assert.equal(validateMemoryEntry({ title: 'a'.repeat(MAX_MEMORY_ENTRY_TITLE_CHARS + 1) }).ok, false)
  assert.equal(validateMemoryEntry({ title: 'ok', body: 'b'.repeat(MAX_MEMORY_ENTRY_BODY_CHARS + 1) }).ok, false)
})

test('validateMemoryEntry rejects code blocks', () => {
  assert.equal(validateMemoryEntry({ title: '示例', body: '```ts\nconst a = 1\n```' }).ok, false)
  assert.equal(validateMemoryEntry({ title: '示例', body: '~~~\nfoo\n~~~' }).ok, false)
})

test('validateMemoryEntry rejects secrets', () => {
  for (const body of ['key: sk-abcdefghijklmnopqrstuvwxyz012345', 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'aws: AKIAIOSFODNN7EXAMPLE', 'password=hunter2hunter2']) {
    assert.equal(validateMemoryEntry({ title: '在 .env 里', body }).ok, false, body)
  }
})

test('upsertMemoryEntry appends a new entry to an empty document', () => {
  const { markdown, updated } = upsertMemoryEntry(buildEmptyMemoryDocument('project'), { title: '先跑测试', body: '失败要修' })
  assert.equal(updated, false)
  assert.match(markdown, /^# 项目记忆/)
  assert.match(markdown, /## 先跑测试\n\n失败要修/)
})

test('upsertMemoryEntry updates an existing entry in place instead of duplicating it', () => {
  const initial = buildEmptyMemoryDocument('project') + '\n## 先跑测试\n\n旧原因\n\n## 另一条\n\n保留\n'
  const { markdown, updated } = upsertMemoryEntry(initial, { title: '先跑测试', body: '新原因' })
  assert.equal(updated, true)
  assert.doesNotMatch(markdown, /旧原因/)
  assert.match(markdown, /新原因/)
  assert.match(markdown, /## 另一条\n\n保留/)
  assert.equal(markdown.match(/## 先跑测试/g)?.length, 1)
  // 就地更新要保持原顺序：更新过的那条仍在另一条前面。
  assert.ok(markdown.indexOf('## 先跑测试') < markdown.indexOf('## 另一条'))
})

test('upsertMemoryEntry matches the title ignoring whitespace differences', () => {
  const initial = `${buildEmptyMemoryDocument('user')}\n## 用中文回复\n\n原因\n`
  const { markdown, updated } = upsertMemoryEntry(initial, { title: '  用中文   回复  ', body: '新原因' })
  assert.equal(updated, true)
  // 就地改，而不是变成第二条。
  assert.equal(markdown.match(/## 用中文/g)?.length, 1)
  assert.match(markdown, /新原因/)
  assert.doesNotMatch(markdown, /\n原因\n/)
})

test('upsertMemoryEntry keeps the document ending with a single newline', () => {
  const { markdown } = upsertMemoryEntry('', { title: '一条' })
  assert.ok(markdown.endsWith('\n'))
  assert.ok(!markdown.endsWith('\n\n'))
})

test('the upserted document parses back into the same entry', () => {
  const { parseMemoryDocument } = loadTsModule('src/core/shared/localAgent/memory.ts')
  const { markdown } = upsertMemoryEntry(buildEmptyMemoryDocument('project'), { title: '先跑测试', body: '失败要修' })
  const entries = parseMemoryDocument(markdown)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].title, '先跑测试')
  assert.match(entries[0].body, /失败要修/)
})
