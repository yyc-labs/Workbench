import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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

test('read_file reports the disk-bytes sha256, not a re-encoded text hash', async () => {
  const dir = makeProject()
  const bomFile = path.join(dir, 'bom.txt')
  fs.writeFileSync(bomFile, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\n', 'utf8')]))
  const read = await run(dir, 'read_file', { path: 'bom.txt' })
  assert.equal(read.data.sha256, createHash('sha256').update(fs.readFileSync(bomFile)).digest('hex'))
  assert.equal(read.data.content, 'hello\n', 'BOM stays out of the text the model sees')
  assert.equal(read.data.totalLines, 1)
  // 写回保留 BOM，且回执 sha 与落盘字节一致（撤销/drift 回读同一坐标系）。
  const edited = await attempt(dir, 'replace_in_file', { path: 'bom.txt', oldText: 'hello', newText: 'HELLO', expectedSha256: read.data.sha256 })
  assert.equal(edited.ok, true)
  const bytes = fs.readFileSync(bomFile)
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
  assert.equal(bytes.toString('utf8').slice(1), 'HELLO\n')
  assert.equal(edited.data.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(edited.change.afterSha, edited.data.sha256)
})

test('non-UTF-8 files are rejected instead of being written back as U+FFFD', async () => {
  const dir = makeProject()
  // 'hello 中文\n' 的 GBK 编码：按 UTF-8 解读会变成替换字符。
  const gbk = Buffer.from([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 0x0a])
  const target = path.join(dir, 'legacy.txt')
  fs.writeFileSync(target, gbk)
  const read = await attempt(dir, 'read_file', { path: 'legacy.txt' })
  assert.equal(read.ok, false)
  assert.equal(read.code, 'UNSUPPORTED_ENCODING')
  // 任何写工具都不会落到这个文件上：字节必须原样保留。
  const write = await attempt(dir, 'write_file', { path: 'legacy.txt', content: 'x', mode: 'overwrite', expectedSha256: 'whatever' })
  assert.equal(write.code, 'UNSUPPORTED_ENCODING')
  assert.deepEqual([...fs.readFileSync(target)], [...gbk])
})

test('replace_in_file tolerates LF oldText in a CRLF file and writes CRLF', async () => {
  const dir = makeProject()
  const target = path.join(dir, 'crlf.txt')
  fs.writeFileSync(target, 'alpha\r\nbeta\r\ngamma\r\n')
  const read = await run(dir, 'read_file', { path: 'crlf.txt' })
  const result = await attempt(dir, 'replace_in_file', { path: 'crlf.txt', expectedSha256: read.data.sha256, oldText: 'alpha\nbeta', newText: 'ALPHA\nBETA' })
  assert.equal(result.ok, true)
  assert.equal(result.data.eol, 'CRLF')
  // 新内容跟着文件走 CRLF，未触碰的行字节不变，也就不会出现混合行尾。
  assert.equal(fs.readFileSync(target, 'utf8'), 'ALPHA\r\nBETA\r\ngamma\r\n')
})

test('edit_file applies mixed anchor and line edits against one base version', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/mix.ts', 'one\ntwo\nthree\n')
  const result = await attempt(dir, 'edit_file', {
    path: 'src/mix.ts',
    expectedSha256: read.data.sha256,
    edits: [
      { op: 'replace', oldText: 'one', newText: 'ONE' },
      { op: 'replaceRange', startLine: 3, endLine: 3, content: 'THREE' },
      { op: 'append', content: 'four' },
    ],
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.applied, 3)
  assert.equal(result.data.totalLines, 4)
  const after = await run(dir, 'read_file', { path: 'src/mix.ts' })
  assert.equal(after.data.content, 'ONE\ntwo\nTHREE\nfour\n')
})

test('edit_file inserts lines around a unique anchor', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/ins.ts', 'a\nb\nc\n')
  const result = await attempt(dir, 'edit_file', {
    path: 'src/ins.ts',
    expectedSha256: read.data.sha256,
    edits: [
      { op: 'insert', anchor: 'b', position: 'after', content: 'x' },
      { op: 'insert', atLine: 1, position: 'before', content: 'top' },
    ],
  })
  assert.equal(result.ok, true)
  const after = await run(dir, 'read_file', { path: 'src/ins.ts' })
  assert.equal(after.data.content, 'top\na\nb\nx\nc\n')
})

test('edit_file is all-or-nothing when one edit is missing', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/all.ts', 'one\ntwo\n')
  const result = await attempt(dir, 'edit_file', {
    path: 'src/all.ts',
    expectedSha256: read.data.sha256,
    edits: [
      { op: 'replace', oldText: 'one', newText: 'ONE' },
      { op: 'delete', oldText: 'not-there' },
    ],
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'NO_MATCH')
  const after = await run(dir, 'read_file', { path: 'src/all.ts' })
  assert.equal(after.data.content, 'one\ntwo\n', 'file must stay untouched')
})

test('edit_file rejects ambiguous anchors and out-of-bounds line ranges', async () => {
  const dir = makeProject()
  const read = await seed(dir, 'src/guard.ts', 'x\nx\ny\nz\n')
  const ambiguous = await attempt(dir, 'edit_file', {
    path: 'src/guard.ts',
    expectedSha256: read.data.sha256,
    edits: [{ op: 'replace', oldText: 'x', newText: 'X' }],
  })
  assert.equal(ambiguous.code, 'MULTIPLE_MATCHES')
  assert.equal(ambiguous.data.editIndex, 0)
  const past = await attempt(dir, 'edit_file', {
    path: 'src/guard.ts',
    expectedSha256: read.data.sha256,
    edits: [{ op: 'replaceRange', startLine: 1, endLine: 99, content: 'X' }],
  })
  assert.equal(past.code, 'INVALID_ARGS')
})

test('edit_file appends to an empty file but rejects line ops on it', async () => {
  const dir = makeProject()
  await run(dir, 'write_file', { path: 'empty.txt', content: '', mode: 'create' })
  const read = await run(dir, 'read_file', { path: 'empty.txt' })
  const appended = await attempt(dir, 'edit_file', { path: 'empty.txt', expectedSha256: read.data.sha256, edits: [{ op: 'append', content: 'hello' }] })
  assert.equal(appended.ok, true)
  assert.equal(appended.data.totalLines, 1)
  const after = await run(dir, 'read_file', { path: 'empty.txt' })
  assert.equal(after.data.content, 'hello')

  await run(dir, 'write_file', { path: 'empty2.txt', content: '', mode: 'create' })
  const read2 = await run(dir, 'read_file', { path: 'empty2.txt' })
  const refused = await attempt(dir, 'edit_file', { path: 'empty2.txt', expectedSha256: read2.data.sha256, edits: [{ op: 'deleteRange', startLine: 1, endLine: 1 }] })
  assert.equal(refused.code, 'INVALID_ARGS')
})

test('edit_file keeps CRLF and BOM while matching LF anchors', async () => {
  const dir = makeProject()
  const target = path.join(dir, 'bom-crlf.txt')
  fs.writeFileSync(target, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('alpha\r\nbeta\r\ngamma\r\n', 'utf8')]))
  const read = await run(dir, 'read_file', { path: 'bom-crlf.txt' })
  const edited = await attempt(dir, 'edit_file', {
    path: 'bom-crlf.txt',
    expectedSha256: read.data.sha256,
    edits: [{ op: 'replace', oldText: 'alpha\nbeta', newText: 'ALPHA\nBETA' }],
  })
  assert.equal(edited.ok, true)
  assert.equal(edited.data.eol, 'CRLF')
  const bytes = fs.readFileSync(target)
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
  assert.equal(bytes.toString('utf8').slice(1), 'ALPHA\r\nBETA\r\ngamma\r\n')
})

test('write_file overwrite keeps CRLF instead of flipping every line', async () => {
  const dir = makeProject()
  const target = path.join(dir, 'win.txt')
  fs.writeFileSync(target, 'one\r\ntwo\r\n')
  const read = await run(dir, 'read_file', { path: 'win.txt' })
  const written = await attempt(dir, 'write_file', { path: 'win.txt', content: 'one\ntwo\nthree\n', mode: 'overwrite', expectedSha256: read.data.sha256 })
  assert.equal(written.ok, true)
  assert.equal(fs.readFileSync(target, 'utf8'), 'one\r\ntwo\r\nthree\r\n')
  assert.equal(written.data.sha256, createHash('sha256').update(fs.readFileSync(target)).digest('hex'))
})

test('read_file counts real lines, keeps trailing newlines and refuses a startLine past the end', async () => {
  const dir = makeProject()
  await seed(dir, 'lines.txt', 'a\nb\nc\n')
  const read = await run(dir, 'read_file', { path: 'lines.txt' })
  assert.equal(read.data.totalLines, 3)
  // content 仍带尾随换行：读回来的内容可以原样写回。
  assert.equal(read.data.content, 'a\nb\nc\n')
  const tail = await run(dir, 'read_file', { path: 'lines.txt', tail: true, count: 2 })
  assert.equal(tail.data.startLine, 2)
  assert.equal(tail.data.content, 'b\nc\n')
  const past = await attempt(dir, 'read_file', { path: 'lines.txt', startLine: 10 })
  assert.equal(past.code, 'INVALID_ARGS')
})

test('read_file reports an empty file as zero lines', async () => {
  const dir = makeProject()
  const created = await run(dir, 'write_file', { path: 'empty.txt', content: '', mode: 'create' })
  assert.equal(created.ok, true)
  const read = await run(dir, 'read_file', { path: 'empty.txt' })
  assert.equal(read.data.totalLines, 0)
  assert.equal(read.data.content, '')
})

test('a patch reports the sha256 of what actually landed on disk', async () => {
  const dir = makeProject()
  await seed(dir, 'src/p.ts', 'one\ntwo\nthree\n')
  const read = await run(dir, 'read_file', { path: 'src/p.ts' })
  const patched = await attempt(dir, 'patch_file', { path: 'src/p.ts', expectedSha256: read.data.sha256, ops: [{ type: 'replaceLines', startLine: 2, endLine: 2, content: 'TWO' }] })
  assert.equal(patched.ok, true)
  const bytes = fs.readFileSync(path.join(dir, 'src', 'p.ts'))
  assert.equal(patched.data.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.equal(patched.data.totalLines, 3)
  // 回执的 sha 能直接当下一次写入的 expectedSha256。
  const reread = await run(dir, 'read_file', { path: 'src/p.ts' })
  assert.equal(reread.data.sha256, patched.data.sha256)
})

test('a patch reports the op count separately from the diff span', async () => {
  const dir = makeProject()
  // 10 行文件只改第 2、9 行：applied 是 2，但 added/removed 是首尾裁剪后的跨度 8/8。
  const lines = Array.from({ length: 10 }, (_, index) => `L${index + 1}`).join('\n')
  await seed(dir, 'span.txt', `${lines}\n`)
  const read = await run(dir, 'read_file', { path: 'span.txt' })
  const patched = await attempt(dir, 'patch_file', {
    path: 'span.txt',
    expectedSha256: read.data.sha256,
    ops: [
      { type: 'replaceLines', startLine: 2, endLine: 2, content: 'L2-changed' },
      { type: 'replaceLines', startLine: 9, endLine: 9, content: 'L9-changed' },
    ],
  })
  assert.equal(patched.ok, true)
  assert.equal(patched.data.applied, 2)
  // added/removed 衡量的是改动跨度，不是改动行数（更不是 op 数量）。
  assert.equal(patched.data.added, 8)
  assert.equal(patched.data.removed, 8)
  const after = await run(dir, 'read_file', { path: 'span.txt' })
  assert.equal(after.data.content, 'L1\nL2-changed\nL3\nL4\nL5\nL6\nL7\nL8\nL9-changed\nL10\n')
})

test('rg args toggle fixed-strings, regex and files-only', () => {
  const base = { query: 'foo', exclusions: { directories: [], files: [] } }
  assert.ok(buildRgSearchArgs(base).includes('--fixed-strings'))
  assert.ok(!buildRgSearchArgs({ ...base, regex: true }).includes('--fixed-strings'))
  assert.ok(buildRgSearchArgs({ ...base, filesOnly: true }).includes('--files-with-matches'))
})
