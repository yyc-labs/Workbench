import test from 'node:test'
import assert from 'node:assert/strict'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createTextPatch, applyTextPatch } = loadTsModule('src/core/electron/main/code-snapshot/delta.ts')

const BASE_HASH = 'b'.repeat(64)

/** 60 行 × ~40 字节：patch 头部固定开销约 100 字节，这个体量下小改动才真的划算。 */
function makeBase(lineCount = 60) {
  return Array.from({ length: lineCount }, (unused, index) => `export const value${index} = "padding-${index % 7}"`).join('\n')
}

function roundTrip(base, current, baseHash = BASE_HASH) {
  const patch = createTextPatch(base, current, { baseHash })
  assert.notEqual(patch, null, 'expected a patch to be produced')
  assert.ok(Buffer.byteLength(patch, 'utf-8') < Buffer.byteLength(current, 'utf-8'), 'patch must be smaller than the full file')
  assert.equal(applyTextPatch(base, patch, baseHash), current)
  return patch
}

test('createTextPatch returns null when there is nothing to encode', () => {
  assert.equal(createTextPatch('a\nb\n', 'a\nb\n', { baseHash: BASE_HASH }), null)
})

test('patch round-trips edits, insertions and deletions', () => {
  const base = `${makeBase()}\n`
  roundTrip(base, base.replace('value20', 'value20Renamed'))
  roundTrip(base, `import { nothing } from "./side"\n${base}`)
  roundTrip(base, base.replace(/export const value30 = "padding-\d"\n/, ''))
  roundTrip(base, `${base}export const tail = 1\n`)
})

test('multiple scattered edits merge into a few hunks', () => {
  const base = `${makeBase()}\n`
  const current = base.replace('value5 ', 'valueFIVE ').replace('value25 ', 'valueTWENTYFIVE ').replace('value50 ', 'valueFIFTY ')
  const patch = roundTrip(base, current)
  const hunkCount = patch.split('\n').filter((line) => line.startsWith('@@ ')).length
  assert.equal(hunkCount, 3)
})

test('patch preserves the absence of a trailing newline', () => {
  const base = makeBase()
  const current = base.replace('value7 ', 'valueSEVEN ')
  const patch = createTextPatch(base, current, { baseHash: BASE_HASH })
  assert.notEqual(patch, null)
  const rebuilt = applyTextPatch(base, patch, BASE_HASH)
  assert.equal(rebuilt, current)
  assert.equal(rebuilt.endsWith('\n'), false)
})

test('patch keeps carriage returns intact for CRLF files', () => {
  const base = `${makeBase().replace(/\n/g, '\r\n')}\r\n`
  const current = base.replace('value11 ', 'valueELEVEN ')
  roundTrip(base, current)
})

test('a brand-new file falls back to a full blob instead of an all-insertion patch', () => {
  const current = `${makeBase(200)}\n`
  // 纯新增的 patch 必然比整文件更大（还要加上下文与头），策略表本就规定新建文件存完整快照。
  assert.equal(createTextPatch('', current, { baseHash: BASE_HASH }), null)
})

test('diff is skipped when files diverge too much or exceed the line cap', () => {
  const base = makeBase(80)
  const current = Array.from({ length: 80 }, (unused, index) => `totally-other-${index}-with-similar-length`)
  assert.equal(createTextPatch(base, `${current.join('\n')}\n`, { baseHash: BASE_HASH }), null)

  const tooLong = `${makeBase(1400)}\n`
  assert.equal(createTextPatch(tooLong, `changed\n${tooLong}`, { baseHash: BASE_HASH, maxLines: 1200 }), null)
})

test('applyTextPatch refuses a patch bound to a different baseline', () => {
  const base = `${makeBase()}\n`
  const patch = createTextPatch(base, base.replace('value9 ', 'valueNINE '), { baseHash: '1'.repeat(64) })
  assert.notEqual(patch, null)
  assert.equal(applyTextPatch(base, patch, '2'.repeat(64)), null)
  assert.notEqual(applyTextPatch(base, patch, '1'.repeat(64)), null)
})

test('applyTextPatch rejects tampered context instead of guessing', () => {
  const base = `${makeBase()}\n`
  const patch = createTextPatch(base, base.replace('value12 ', 'valueTWELVE '), { baseHash: BASE_HASH })
  assert.equal(applyTextPatch(base, patch.replace('value12', 'valueMOLE'), BASE_HASH), null)
  const unrelated = Array.from({ length: 60 }, (unused, index) => `unrelated-${index}-but-similar-length`).join('\n')
  assert.equal(applyTextPatch(`${unrelated}\n`, patch, BASE_HASH), null)
})

test('applyTextPatch rejects a truncated or malformed patch', () => {
  const base = `${makeBase()}\n`
  const patch = createTextPatch(base, `${base}export const tail = 1\n`, { baseHash: BASE_HASH })
  const headerEnd = patch.indexOf('\n', patch.indexOf('@@'))
  assert.equal(applyTextPatch(base, patch.slice(0, headerEnd), BASE_HASH), null)
  assert.equal(applyTextPatch(base, 'NOT A PATCH\n', BASE_HASH), null)
  assert.equal(applyTextPatch(base, `${PATCH_MISSING_BASE()}`, BASE_HASH), null)
})

function PATCH_MISSING_BASE() {
  return 'WBPATCH1\n@@ -1,1 +1,1 @@\n-x\n+y\n'
}
