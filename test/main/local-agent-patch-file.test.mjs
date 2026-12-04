import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { MAX_PATCH_OPS, applyFilePatch, detectPatchEol, parseFilePatchOps } = loadTsModule('src/core/electron/main/local-agent/tools/patch-ops.ts')
const { countTextLines } = loadTsModule('src/core/electron/main/local-agent/path-utils.ts')

test('detectPatchEol picks the dominant line ending', () => {
  assert.equal(detectPatchEol('a\nb\nc\n'), '\n')
  assert.equal(detectPatchEol('a\r\nb\r\nc\r\n'), '\r\n')
  assert.equal(detectPatchEol('no newline at all'), '\n')
  // 混合时按占多数的走，避免把少数派行尾扩散成新风格。
  assert.equal(detectPatchEol('a\r\nb\r\nc\n'), '\r\n')
})

test('append keeps the file EOL style and never mixes endings', () => {
  const base = 'a\r\nb\r\n'
  const patched = applyFilePatch(base, [{ type: 'append', content: 'c\nd' }])
  // 追加沿用文件自身的 CRLF，不在同一文件里混入裸 LF。
  assert.equal(patched.content, 'a\r\nb\r\nc\r\nd\r\n')
  assert.equal(patched.eol, '\r\n')
  assert.equal(patched.changed, true)
  assert.equal(patched.totalLines, 4)
})

test('append on a file without a trailing newline does not glue onto the last line', () => {
  const patched = applyFilePatch('a\nb', [{ type: 'append', content: 'c' }])
  assert.equal(patched.content, 'a\nb\nc')
})

test('append on an empty file writes exactly the given content', () => {
  // 空文件没有"结尾换行"可言：追加不再凭空补一个换行。
  const patched = applyFilePatch('', [{ type: 'append', content: 'first\nsecond' }])
  assert.equal(patched.content, 'first\nsecond')
  assert.equal(patched.totalLines, 2)
})

test('append after a file ending with a blank line stays single-spaced', () => {
  const patched = applyFilePatch('a\nb\n', [{ type: 'append', content: 'c' }])
  assert.equal(patched.content, 'a\nb\nc\n')
  assert.equal(patched.totalLines, 3)
})

test('insertBefore and insertAfter anchor on 1-based line numbers', () => {
  const base = 'one\ntwo\nthree\n'
  const before = applyFilePatch(base, [{ type: 'insertBefore', line: 2, content: 'inserted-before' }])
  assert.equal(before.content, 'one\ninserted-before\ntwo\nthree\n')
  const after = applyFilePatch(base, [{ type: 'insertAfter', line: 2, content: 'inserted-after' }])
  assert.equal(after.content, 'one\ntwo\ninserted-after\nthree\n')
})

test('replaceLines and deleteLines work on inclusive ranges', () => {
  const base = 'one\ntwo\nthree\nfour\n'
  const replaced = applyFilePatch(base, [{ type: 'replaceLines', startLine: 2, endLine: 3, content: 'TWO\nTHREE' }])
  assert.equal(replaced.content, 'one\nTWO\nTHREE\nfour\n')
  const deleted = applyFilePatch(base, [{ type: 'deleteLines', startLine: 2, endLine: 3 }])
  assert.equal(deleted.content, 'one\nfour\n')
})

test('every op in a batch refers to the same base version', () => {
  // 行号都取自 expectedSha256 那一版：批量编辑不需要模型自己算位移。
  const base = 'one\ntwo\nthree\nfour\nfive\n'
  const patched = applyFilePatch(base, [
    { type: 'replaceLines', startLine: 2, endLine: 2, content: 'TWO' },
    { type: 'insertAfter', line: 4, content: 'four-point-five' },
    { type: 'append', content: 'six' },
  ])
  assert.equal(patched.content, 'one\nTWO\nthree\nfour\nfour-point-five\nfive\nsix\n')
  assert.equal(patched.totalLines, 7)
})

test('a descending ops array gives the same result as an ascending one', () => {
  // 行号是基版坐标：先改后面的行、再改前面的行，不会被前序增删推移。
  const base = 'A\nB\nC\nD\nE\n'
  const ascending = applyFilePatch(base, [
    { type: 'replaceLines', startLine: 2, endLine: 2, content: 'B2' },
    { type: 'deleteLines', startLine: 4, endLine: 4 },
  ])
  const descending = applyFilePatch(base, [
    { type: 'deleteLines', startLine: 4, endLine: 4 },
    { type: 'replaceLines', startLine: 2, endLine: 2, content: 'B2' },
  ])
  assert.equal(ascending.content, 'A\nB2\nC\nE\n')
  assert.equal(descending.content, ascending.content)
})

test('a preceding delete cannot shift a later replacement onto another line', () => {
  // 前序 op 净减少行数时，累加偏移的实现会把第一行的替换落到最后一行上。
  const patched = applyFilePatch('one\ntwo\nthree\nfour\n', [
    { type: 'deleteLines', startLine: 4, endLine: 4 },
    { type: 'replaceLines', startLine: 1, endLine: 1, content: 'ONE' },
  ])
  assert.equal(patched.content, 'ONE\ntwo\nthree\n')
})

test('append listed before a delete still appends after the surviving lines', () => {
  // append 写在最前面时不能再被后续 op 的偏移吃掉。
  const patched = applyFilePatch('A\nB\nC\nD\nE\n', [
    { type: 'append', content: 'F' },
    { type: 'deleteLines', startLine: 5, endLine: 5 },
  ])
  assert.equal(patched.content, 'A\nB\nC\nD\nF\n')
  assert.equal(patched.changed, true)
})

test('insertAfter listed before replaceLines keeps both on their own base lines', () => {
  const patched = applyFilePatch('A\nB\nC\nD\nE\n', [
    { type: 'insertAfter', line: 5, content: 'X' },
    { type: 'replaceLines', startLine: 1, endLine: 1, content: 'AA' },
  ])
  assert.equal(patched.content, 'AA\nB\nC\nD\nE\nX\n')
})

test('totalLines uses the read_file convention (a trailing newline is not an extra line)', () => {
  assert.equal(countTextLines(''), 0)
  assert.equal(countTextLines('a'), 1)
  assert.equal(countTextLines('a\n'), 1)
  assert.equal(countTextLines('a\nb'), 2)
  assert.equal(countTextLines('a\nb\n'), 2)
  assert.equal(countTextLines('a\n\n'), 2)
  assert.equal(applyFilePatch('a\nb\n', [{ type: 'append', content: 'c' }]).totalLines, 3)
  assert.equal(applyFilePatch('a\nb', [{ type: 'append', content: 'c' }]).totalLines, 3)
})

test('out-of-range and inverted ranges are rejected before anything is written', () => {
  const base = 'one\ntwo'
  assert.throws(() => applyFilePatch(base, [{ type: 'deleteLines', startLine: 1, endLine: 5 }]), /but the file has 2 line/)
  assert.throws(() => applyFilePatch(base, [{ type: 'insertBefore', line: 9, content: 'x' }]), /but the file has 2 line/)
  assert.throws(() => applyFilePatch(base, [{ type: 'replaceLines', startLine: 2, endLine: 1, content: 'x' }]), /endLine must not be smaller than startLine/)
  // 越界与合法 op 混在一批时，整批失败，不做部分应用。
  assert.throws(
    () =>
      applyFilePatch(base, [
        { type: 'append', content: 'ok' },
        { type: 'deleteLines', startLine: 1, endLine: 9 },
      ]),
    /but the file has 2 line/,
  )
})

test('an empty file only accepts append', () => {
  // 空文件没有可锚定的行：insertBefore 1 以前会悄悄补出一个换行。
  assert.throws(() => applyFilePatch('', [{ type: 'insertBefore', line: 1, content: 'x' }]), /file is empty/)
  assert.throws(() => applyFilePatch('', [{ type: 'replaceLines', startLine: 1, endLine: 1, content: 'x' }]), /file is empty/)
  assert.throws(() => applyFilePatch('', [{ type: 'deleteLines', startLine: 1, endLine: 1 }]), /file is empty/)
})

test('overlapping ranges are rejected instead of silently composing', () => {
  const base = 'one\ntwo\nthree\nfour\n'
  assert.throws(
    () =>
      applyFilePatch(base, [
        { type: 'replaceLines', startLine: 2, endLine: 3, content: 'x' },
        { type: 'deleteLines', startLine: 3, endLine: 4 },
      ]),
    /overlaps/,
  )
})

test('an insert inside a replaced range is rejected instead of being relocated', () => {
  assert.throws(
    () =>
      applyFilePatch('one\ntwo\nthree\nfour\n', [
        { type: 'replaceLines', startLine: 2, endLine: 3, content: 'x' },
        { type: 'insertBefore', line: 3, content: 'y' },
      ]),
    /inside the range/,
  )
  // 区间前后两侧的插入仍然成立。
  const patched = applyFilePatch('one\ntwo\nthree\nfour\n', [
    { type: 'replaceLines', startLine: 2, endLine: 3, content: 'X' },
    { type: 'insertBefore', line: 2, content: 'lead' },
    { type: 'insertAfter', line: 4, content: 'tail' },
  ])
  assert.equal(patched.content, 'one\nlead\nX\nfour\ntail\n')
})

test('parseFilePatchOps normalizes valid ops and rejects malformed ones', () => {
  assert.deepEqual(parseFilePatchOps([{ type: 'append', content: 'x' }]), [{ type: 'append', content: 'x' }])
  assert.deepEqual(parseFilePatchOps([{ type: 'deleteLines', startLine: 2, endLine: 4 }]), [{ type: 'deleteLines', startLine: 2, endLine: 4 }])
  // 行号必须是 >= 1 的整数。
  assert.throws(() => parseFilePatchOps([{ type: 'insertAfter', line: 0, content: 'x' }]), /must be a positive integer/)
  assert.throws(() => parseFilePatchOps([{ type: 'insertAfter', line: 1.5, content: 'x' }]), /must be a positive integer/)
  assert.throws(() => parseFilePatchOps([{ type: 'append', content: 42 }]), /content must be a string/)
  assert.throws(() => parseFilePatchOps([{ type: 'deleteLines' }]), /must be a positive integer/)
  assert.throws(() => parseFilePatchOps([{ type: 'rename' }]), /type must be one of/)
  assert.throws(() => parseFilePatchOps([]), /non-empty array/)
  assert.throws(() => parseFilePatchOps('append'), /non-empty array/)
})

test('parseFilePatchOps caps the number of ops per call', () => {
  const many = Array.from({ length: MAX_PATCH_OPS + 1 }, () => ({ type: 'append', content: 'x' }))
  assert.throws(() => parseFilePatchOps(many), new RegExp(`at most ${MAX_PATCH_OPS}`))
  assert.equal(parseFilePatchOps(many.slice(0, MAX_PATCH_OPS)).length, MAX_PATCH_OPS)
})

test('a no-op patch reports unchanged so the caller can skip the write', () => {
  const base = 'a\nb\n'
  const patched = applyFilePatch(base, [{ type: 'replaceLines', startLine: 1, endLine: 1, content: 'a' }])
  assert.equal(patched.changed, false)
  assert.equal(patched.content, base)
})
