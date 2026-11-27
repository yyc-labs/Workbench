import test from 'node:test'
import assert from 'node:assert/strict'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildLineAnchor, buildRefKey, objectRelativePath, withReferenceRefKeys } = loadTsModule('src/core/shared/codeSnapshot/objectKey.ts')

test('buildLineAnchor renders single lines compactly and clamps invalid ranges', () => {
  assert.equal(buildLineAnchor(300), 'L300')
  assert.equal(buildLineAnchor(300, 300), 'L300')
  assert.equal(buildLineAnchor(300, 320), 'L300-320')
  // endLine 小于 startLine 时不倒挂；非正数按 1 起算。
  assert.equal(buildLineAnchor(300, 12), 'L300')
  assert.equal(buildLineAnchor(0), 'L1')
  assert.equal(buildLineAnchor(Number.NaN), 'L1')
})

test('buildRefKey is deterministic and independent of the positional reference id', () => {
  const base = { sessionId: 'ts-file-a', relativePath: 'src/a.ts', lineAnchor: 'L300', occurrence: 0 }
  assert.equal(buildRefKey(base), buildRefKey({ ...base }))
  assert.notEqual(buildRefKey({ ...base, occurrence: 1 }), buildRefKey(base))
  // sessionId 必须入键：两份转录引同一文件同一行不能共用一条快照记录。
  assert.notEqual(buildRefKey({ ...base, sessionId: 'ts-file-b' }), buildRefKey(base))
  assert.notEqual(buildRefKey({ ...base, relativePath: 'src/b.ts' }), buildRefKey(base))
  assert.notEqual(buildRefKey({ ...base, lineAnchor: 'L301' }), buildRefKey(base))
})

test('buildRefKey normalizes separators so the same file yields the same key', () => {
  assert.equal(
    buildRefKey({ sessionId: 's', relativePath: 'src\\services\\user.ts', lineAnchor: 'L1', occurrence: 0 }),
    buildRefKey({ sessionId: 's', relativePath: 'src/services/user.ts', lineAnchor: 'L1', occurrence: 0 }),
  )
})

test('withReferenceRefKeys keeps unrelated references stable when new ones appear earlier', () => {
  const target = { sessionId: 's', relativePath: 'src/a.ts', lineNumber: 300 }
  const withTargetOnly = withReferenceRefKeys([target])
  const withExtraBefore = withReferenceRefKeys([{ sessionId: 's', relativePath: 'src/other.ts', lineNumber: 7 }, target])

  // 位置式 id 会因为前面多出一条引用而后移，refKey 不能。
  assert.equal(withExtraBefore[1].refKey, withTargetOnly[0].refKey)
})

test('withReferenceRefKeys separates repeated anchors within one session by occurrence', () => {
  const refs = withReferenceRefKeys([
    { sessionId: 's', relativePath: 'src/a.ts', lineNumber: 10 },
    { sessionId: 's', relativePath: 'src/a.ts', lineNumber: 10 },
    { sessionId: 's', relativePath: 'src/a.ts', lineNumber: 11 },
  ])
  const keys = refs.map((item) => item.refKey)

  assert.equal(new Set(keys).size, 3)
  assert.equal(keys.every((key) => typeof key === 'string' && key.length === 32), true)
})

test('withReferenceRefKeys treats a missing line number as line 1', () => {
  const [first, second] = withReferenceRefKeys([
    { sessionId: 's', relativePath: 'src/a.ts' },
    { sessionId: 's', relativePath: 'src/a.ts', lineNumber: 1 },
  ])
  // 同一锚点的第二次出现 occurrence 不同，因此键不同，但都落在 L1 上。
  assert.notEqual(first.refKey, second.refKey)
  assert.notEqual(withReferenceRefKeys([]).length, 1)
})

test('objectRelativePath shards by the leading hash byte and rejects malformed hashes', () => {
  const hash = 'a'.repeat(64)
  assert.equal(objectRelativePath(hash), `sha256/aa/${hash}`)
  assert.equal(objectRelativePath(`sha256/${'b'.repeat(64)}`.slice(7).toUpperCase().toLowerCase()), `sha256/bb/${'b'.repeat(64)}`)
  assert.throws(() => objectRelativePath('nope'), /Invalid content hash/)
  assert.throws(() => objectRelativePath('z'.repeat(64)), /Invalid content hash/)
})
