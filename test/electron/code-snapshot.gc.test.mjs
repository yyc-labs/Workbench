import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'

import { stubElectronApp } from '../helpers/electron-app-stub.mjs'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const workspace = mkdtempSync(path.join(os.tmpdir(), 'code-snapshot-gc-'))
stubElectronApp(path.join(workspace, 'userData'))

const { openSnapshotIndex } = loadTsModule('src/core/electron/main/code-snapshot/snapshot-index.ts')
const { createObjectStore, sha256Hex } = loadTsModule('src/core/electron/main/code-snapshot/object-store.ts')
const { createCodeSnapshotCaptureService } = loadTsModule('src/core/electron/main/code-snapshot/capture-service.ts')
const { createCodeSnapshotResolveService } = loadTsModule('src/core/electron/main/code-snapshot/resolve-service.ts')
const { createCodeSnapshotGcService } = loadTsModule('src/core/electron/main/code-snapshot/gc.ts')

const openedIndexes = []

function createHarness() {
  const projectPath = path.join(workspace, 'project')
  mkdirSync(projectPath, { recursive: true })
  const index = openSnapshotIndex(path.join(workspace, 'userData', 'snapshots.db'))
  openedIndexes.push(index)
  const objects = createObjectStore()
  const deps = { index, objects, getProjectPathById: () => projectPath }
  return {
    projectPath,
    index,
    objects,
    capture: createCodeSnapshotCaptureService(deps).capture,
    resolve: createCodeSnapshotResolveService(deps),
    gc: createCodeSnapshotGcService(deps),
    write(relativePath, text) {
      const target = path.join(projectPath, ...relativePath.split('/'))
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, text)
      return target
    },
  }
}

function requestFor(projectId, sessionId, relativePath) {
  return { projectId, sessionId, relativePath, startLine: 1, trigger: 'scan' }
}

test.after(() => {
  for (const index of openedIndexes) {
    try {
      index.close()
    } catch {}
  }
  try {
    rmSync(workspace, { recursive: true, force: true })
  } catch {}
})

test('pruning keeps objects still referenced by another transcript', async () => {
  const harness = createHarness()
  const shared = 'export const shared = 1\n'
  harness.write('src/shared.ts', shared)
  harness.write('src/only-a.ts', 'export const a = 1\n')

  const inA = await harness.capture(requestFor('gcA', 'ts-file-a', 'src/shared.ts'))
  await harness.capture(requestFor('gcA', 'ts-file-a', 'src/only-a.ts'))
  const inB = await harness.capture(requestFor('gcA', 'ts-file-b', 'src/shared.ts'))
  assert.equal(inA.refKey !== inB.refKey, true)

  const before = await harness.objects.listObjectHashes('gcA')
  assert.equal(before.length, 2, 'the same content in two transcripts collapses into one object')

  const removed = await harness.gc.pruneSession('gcA', 'ts-file-a')
  assert.equal(removed.removedRecords, 2)
  // only-a 的对象彻底孤立，shared 的对象仍被会话 b 引用。
  assert.equal(removed.removedObjects, 1)
  assert.equal((await harness.objects.listObjectHashes('gcA')).length, 1)
  assert.equal((await harness.resolve.getContent(inB.refKey)).content, shared)
})

test('an orphaned object left by a stale record is reclaimed without touching records', async () => {
  const harness = createHarness()
  harness.write('src/x.ts', 'export const x = 1\n')
  await harness.capture(requestFor('gcB', 'ts-file-b', 'src/x.ts'))
  const written = await harness.objects.writeObject('gcB', 'orphan payload')
  assert.ok(written)

  const result = await harness.gc.prune('gcB')
  assert.equal(result.removedObjects, 1)
  assert.equal(result.removedRecords, 0)
  assert.equal(result.freedBytes, Buffer.byteLength('orphan payload'))
  assert.equal(harness.index.listRecords('gcB').length, 1)
})

test('clear drops snapshots but leaves the reference readable against the working tree', async () => {
  const harness = createHarness()
  const snapshotText = 'export const frozen = 1\n'
  harness.write('src/frozen.ts', snapshotText)
  const captured = await harness.capture(requestFor('gcC', 'ts-file-c', 'src/frozen.ts'))
  harness.write('src/frozen.ts', 'export const frozen = 2\n')

  const cleared = await harness.gc.clearProject('gcC')
  assert.equal(cleared.removedRecords, 1)
  assert.equal(cleared.removedObjects, 1)
  assert.equal((await harness.objects.listObjectHashes('gcC')).length, 0)

  const afterClear = await harness.resolve.getContent(captured.refKey, { projectId: 'gcC', relativePath: 'src/frozen.ts' })
  assert.equal(afterClear.source, 'snapshot-missing')
  assert.equal(afterClear.content, 'export const frozen = 2\n')
})

test('a bundle round-trips snapshots into a machine that no longer has the objects', async () => {
  const harness = createHarness()
  const text = 'export const migrated = "payload"\n'
  harness.write('src/migrate.ts', text)
  const captured = await harness.capture(requestFor('gcD', 'ts-file-d', 'src/migrate.ts'))

  const exported = await harness.gc.exportBundle('gcD')
  assert.equal(exported.ok, true)
  assert.equal(exported.recordCount, 1)
  assert.equal(exported.objectCount, 1)
  const bundle = JSON.parse(readFileSync(exported.filePath, 'utf-8'))
  assert.equal(bundle.projectId, 'gcD')
  assert.equal(bundle.objects[0].hash, sha256Hex(text))

  await harness.gc.clearProject('gcD')
  assert.equal((await harness.resolve.getContent(captured.refKey)).source, 'snapshot-missing')

  const imported = await harness.gc.importBundle('other-project', exported.filePath)
  assert.equal(imported.ok, true)
  assert.equal(imported.recordCount, 1)
  // 落库挂到当前项目，包里的来源项目 id 不会串库。
  const restored = harness.index.get(captured.refKey)
  assert.equal(restored.projectId, 'other-project')
  assert.equal((await harness.resolve.getContent(captured.refKey)).source, 'snapshot')
  assert.equal((await harness.resolve.getContent(captured.refKey)).content, text)
})

test('a tampered or truncated bundle is refused instead of half-imported', async () => {
  const harness = createHarness()
  const badPath = path.join(workspace, 'bad.json')
  writeFileSync(badPath, JSON.stringify({ version: 9, records: [], objects: [] }), 'utf-8')
  const unsupported = await harness.gc.importBundle('gcE', badPath)
  assert.equal(unsupported.ok, false)
  assert.equal(unsupported.error, 'unsupported-bundle')

  writeFileSync(badPath, '{not json', 'utf-8')
  assert.equal((await harness.gc.importBundle('gcE', badPath)).error, 'malformed-json')

  writeFileSync(
    badPath,
    JSON.stringify({
      version: 1,
      projectId: 'gcE',
      exportedAt: 1,
      records: [{ refKey: 'r1', projectId: 'gcE', sessionId: 'ts-file-e', sourcePath: 'a.ts', lineAnchor: 'L1', startLine: 1, endLine: 1, contentHash: '', captureState: 'ok', storageType: 'blob', objectHash: 'f'.repeat(64), byteSize: 1, capturedAt: 1, captureTrigger: 'scan', baselineKind: 'none' }],
      objects: [{ hash: 'f'.repeat(64), data: Buffer.from('tampered').toString('base64') }],
    }),
    'utf-8',
  )
  const tampered = await harness.gc.importBundle('gcF', badPath)
  assert.equal(tampered.ok, false)
  assert.equal(tampered.error, 'nothing-imported')
  assert.equal(harness.index.get('r1'), null, 'a record whose object failed verification must not be installed')
})
