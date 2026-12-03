import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { executeFileTool } = loadTsModule('src/core/electron/main/local-agent/tools/file-tools.ts')
const { buildRgSearchArgs } = loadTsModule('src/core/electron/main/local-agent/file-ops.ts')

const EXCLUSIONS = { directories: [], files: [] }
const MAX_WRITE = 1024 * 1024

function makeProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-edits-'))
}

async function run(dir, name, args, overrides = {}) {
  return await executeFileTool(name, args, {
    projectPath: dir,
    maxFileWriteBytes: MAX_WRITE,
    exclusions: EXCLUSIONS,
    locale: 'en-US',
    ...overrides,
  })
}

/** 错误路径以 AgentToolError 抛出（由 react-loop 捕获成失败工具卡），这里还原成返回形态方便断言。 */
async function attempt(dir, name, args) {
  try {
    return await run(dir, name, args)
  } catch (error) {
    return { ok: false, code: error.code, data: error.data }
  }
}

async function seed(dir, rel, content) {
  const created = await run(dir, 'write_file', { path: rel, content, mode: 'create' })
  assert.equal(created.ok, true)
  return await run(dir, 'read_file', { path: rel })
}

test('batch edits apply in order and produce one atomic result', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/a.ts', 'alpha\nbeta\ngamma\n')
  const result = await attempt(dir, 'replace_in_file', {
    path: 'src/a.ts',
    expectedSha256: read.data.sha256,
    edits: [
      { oldText: 'alpha', newText: 'ALPHA' },
      { oldText: 'gamma', newText: 'GAMMA' },
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.applied, 2)
  const after = await run(dir, 'read_file', { path: 'src/a.ts' })
  assert.equal(after.data.content, 'ALPHA\nbeta\nGAMMA\n')
})

test('a failing batch edit writes nothing', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/b.ts', 'one\ntwo\n')
  const result = await attempt(dir, 'replace_in_file', {
    path: 'src/b.ts',
    expectedSha256: read.data.sha256,
    edits: [
      { oldText: 'one', newText: 'ONE' },
      { oldText: 'not-there', newText: 'X' },
    ],
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NO_MATCH')
  const after = await run(dir, 'read_file', { path: 'src/b.ts' })
  assert.equal(after.data.content, 'one\ntwo\n', 'file must stay untouched')
})

test('stale sha fails with FILE_CHANGED and reports the current sha', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/c.ts', 'before\n')
  fs.writeFileSync(path.join(dir, 'src', 'c.ts'), 'external-change\n', 'utf8')
  const result = await attempt(dir, 'replace_in_file', { path: 'src/c.ts', oldText: 'before', newText: 'after', expectedSha256: read.data.sha256 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'FILE_CHANGED')
  const reread = await run(dir, 'read_file', { path: 'src/c.ts' })
  assert.equal(result.data.currentSha256, reread.data.sha256)
})

test('ambiguous batch edit reports the offending index', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/d.ts', 'x\nx\ny\n')
  const result = await attempt(dir, 'replace_in_file', {
    path: 'src/d.ts',
    expectedSha256: read.data.sha256,
    edits: [{ oldText: 'x', newText: 'z' }],
  })
  assert.equal(result.code, 'MULTIPLE_MATCHES')
  assert.equal(result.data.editIndex, 0)
})

test('single oldText/newText form still works', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/e.ts', 'hello world\n')
  const result = await attempt(dir, 'replace_in_file', { path: 'src/e.ts', oldText: 'world', newText: 'agent', expectedSha256: read.data.sha256 })
  assert.equal(result.ok, true)
  const after = await run(dir, 'read_file', { path: 'src/e.ts' })
  assert.equal(after.data.content, 'hello agent\n')
})

test('write_file overwrite rejects stale sha with FILE_CHANGED', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/f.ts', 'v1\n')
  fs.writeFileSync(path.join(dir, 'src', 'f.ts'), 'v2\n', 'utf8')
  const result = await attempt(dir, 'write_file', { path: 'src/f.ts', content: 'v3\n', mode: 'overwrite', expectedSha256: read.data.sha256 })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'FILE_CHANGED')
})

test('rg args toggle fixed-strings, regex and files-only', () => {
  const base = { query: 'foo', exclusions: { directories: [], files: [] } }
  assert.ok(buildRgSearchArgs(base).includes('--fixed-strings'))
  assert.ok(!buildRgSearchArgs({ ...base, regex: true }).includes('--fixed-strings'))
  assert.ok(buildRgSearchArgs({ ...base, filesOnly: true }).includes('--files-with-matches'))
})
