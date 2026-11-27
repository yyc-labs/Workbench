import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'

import { stubElectronApp } from '../helpers/electron-app-stub.mjs'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const workspace = mkdtempSync(path.join(os.tmpdir(), 'code-snapshot-pipeline-'))
stubElectronApp(path.join(workspace, 'userData'))

const { openSnapshotIndex } = loadTsModule('src/core/electron/main/code-snapshot/snapshot-index.ts')
const { createObjectStore, sha256Hex } = loadTsModule('src/core/electron/main/code-snapshot/object-store.ts')
const { createCodeSnapshotCaptureService } = loadTsModule('src/core/electron/main/code-snapshot/capture-service.ts')
const { createCodeSnapshotResolveService } = loadTsModule('src/core/electron/main/code-snapshot/resolve-service.ts')
const { createGitBaselinePlanner } = loadTsModule('src/core/electron/main/code-snapshot/git-baseline.ts')

const COMMIT = 'a'.repeat(40)
const BLOB_OID = 'b'.repeat(40)
const PROJECT_ID = 'p1'
const SESSION_ID = 'ts-file-demo'

let caseIndex = 0
const openedIndexes = []

/** 每个用例一套独立项目目录 + 索引，避免共享 SQLite 句柄。 */
function createHarness(gitReader) {
  caseIndex += 1
  const projectPath = path.join(workspace, `project-${caseIndex}`)
  mkdirSync(projectPath, { recursive: true })
  const index = openSnapshotIndex(path.join(workspace, `userData-${caseIndex}`, 'snapshots.db'))
  openedIndexes.push(index)
  const objects = createObjectStore()
  const deps = {
    index,
    objects,
    getProjectPathById: (projectId) => (projectId === PROJECT_ID ? projectPath : null),
    ...(gitReader ? { planStorage: createGitBaselinePlanner({ reader: gitReader, objects }) } : {}),
  }
  return {
    projectPath,
    capture: createCodeSnapshotCaptureService(deps).capture,
    resolve: createCodeSnapshotResolveService(deps),
    index,
    objects,
    write(relativePath, text) {
      const target = path.join(projectPath, ...relativePath.split('/'))
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, text)
      return target
    },
  }
}

function requestFor(relativePath, extra = {}) {
  return { projectId: PROJECT_ID, sessionId: SESSION_ID, relativePath, startLine: 1, trigger: 'scan', ...extra }
}

function fakeReader(content) {
  return {
    readHeadBlob: async () => (content === null ? null : { commit: COMMIT, blobOid: BLOB_OID, content: Buffer.from(content, 'utf-8') }),
  }
}

/** 60 行 × ~40 字节：够让单行改动的 patch 明显小于整文件对象。 */
function baselineFile(lineCount = 60) {
  return Array.from({ length: lineCount }, (unused, index) => `export const value${index} = "padding-${index % 7}"`).join('\n')
}

test('without a git baseline the whole file is stored as one content-addressed object', async () => {
  const text = `${baselineFile()}\n`
  const harness = createHarness(null)
  harness.write('src/app.ts', text)

  const captured = await harness.capture(requestFor('src/app.ts'))
  assert.equal(captured.ok, true)
  assert.equal(captured.storageType, 'blob')

  const record = harness.index.get(captured.refKey)
  assert.equal(record.baselineKind, 'none')
  assert.equal(record.sourceCommit, undefined)
  assert.equal(record.contentHash, sha256Hex(text))
  assert.ok(await harness.objects.hasObject(PROJECT_ID, record.objectHash))

  const content = await harness.resolve.getContent(captured.refKey)
  assert.equal(content.source, 'snapshot')
  assert.equal(content.content, text)
  assert.equal(content.byteSize, Buffer.byteLength(text, 'utf-8'))
})

test('a small working-tree edit against HEAD is stored as base object + patch object', async () => {
  const base = baselineFile()
  const current = base.replace('value7', 'value7Changed')
  const harness = createHarness(fakeReader(base))
  harness.write('src/app.ts', current)

  const captured = await harness.capture(requestFor('src/app.ts'))
  assert.equal(captured.storageType, 'delta')

  const record = harness.index.get(captured.refKey)
  assert.equal(record.baselineKind, 'git-head')
  assert.equal(record.sourceCommit, COMMIT)
  assert.equal(record.sourceBlobOid, BLOB_OID)
  assert.ok(await harness.objects.hasObject(PROJECT_ID, record.baseHash))
  assert.ok(await harness.objects.hasObject(PROJECT_ID, record.patchHash))
  assert.equal(await harness.objects.hasObject(PROJECT_ID, record.contentHash), false, 'delta must not also store the full file')

  const rebuilt = await harness.resolve.getContent(captured.refKey)
  assert.equal(rebuilt.source, 'snapshot')
  assert.equal(rebuilt.content, current)
})

test('a git baseline whose patch does not pay off falls back to a full object', async () => {
  const base = baselineFile(80)
  const current = baselineFile(80).replace(/value/g, 'valueX')
  const harness = createHarness(fakeReader(base))
  harness.write('src/app.ts', current)

  const captured = await harness.capture(requestFor('src/app.ts'))
  assert.equal(captured.storageType, 'blob')

  const record = harness.index.get(captured.refKey)
  assert.equal(record.baselineKind, 'git-head', 'HEAD is still recorded even when the body is a full object')
  assert.equal(record.contentHash, sha256Hex(current))
  assert.equal((await harness.resolve.getContent(captured.refKey)).content, current)
})

test('the first capture freezes the file: later edits need an explicit force', async () => {
  const first = `${baselineFile()}\n`
  const harness = createHarness(null)
  harness.write('src/app.ts', first)
  const captured = await harness.capture(requestFor('src/app.ts'))

  harness.write('src/app.ts', 'export const rewritten = true\n')
  const recaptured = await harness.capture(requestFor('src/app.ts'))
  assert.equal(recaptured.refKey, captured.refKey)
  assert.equal((await harness.resolve.getContent(captured.refKey)).content, first, 'a reference must keep showing the version it was created against')

  const forced = await harness.capture(requestFor('src/app.ts', { force: true, trigger: 'editor' }))
  assert.equal(forced.storageType, 'blob')
  const afterForce = await harness.resolve.getContent(captured.refKey)
  assert.equal(afterForce.content, 'export const rewritten = true\n')
  assert.equal(harness.index.get(captured.refKey).captureTrigger, 'editor')
})

test('non-text, out-of-scope and missing references skip capturing and fall back to the live file', async () => {
  const harness = createHarness(null)
  harness.write('assets/logo.png', 'fake-png-bytes')
  harness.write('src/gone.ts', 'export const a = 1\n')

  const nonText = await harness.capture(requestFor('assets/logo.png'))
  assert.equal(nonText.captureState, 'skipped')
  assert.equal(nonText.skipReason, 'non-text')

  const outOfScope = await harness.capture(requestFor('src/gone.ts', { sessionId: 'ts-process-1' }))
  assert.equal(outOfScope.skipReason, 'source-out-of-scope')

  harness.write('src/app.ts', 'export const b = 2\n')
  const missing = await harness.capture(requestFor('src/nope.ts'))
  assert.equal(missing.skipReason, 'missing')

  const skipped = await harness.resolve.getContent(nonText.refKey)
  assert.equal(skipped.source, 'live')
  assert.equal(skipped.captureState, 'skipped')
  assert.equal(skipped.skipReason, 'non-text')
  assert.equal(skipped.content, undefined, 'the image has no text preview to fabricate')

  const missingContent = await harness.resolve.getContent(missing.refKey)
  assert.equal(missingContent.source, 'live')
  assert.equal(missingContent.fileMissing, true)

  // 完全没有记录的引用（未参与快照的转录）也要能按调用方给的路径读到工作区文件。
  const neverSeeded = await harness.resolve.getContent('ffffffffffffffffffffffffffffffff', { projectId: PROJECT_ID, relativePath: 'src/app.ts' })
  assert.equal(neverSeeded.source, 'snapshot-missing')
  assert.equal(neverSeeded.content, 'export const b = 2\n')
})

test('compare reports the snapshot against the working tree without touching either', async () => {
  const snapshotText = `${baselineFile()}\n`
  const harness = createHarness(null)
  harness.write('src/app.ts', snapshotText)
  const captured = await harness.capture(requestFor('src/app.ts'))
  const liveText = snapshotText.replace('value3', 'value3Edited')
  harness.write('src/app.ts', liveText)

  const compare = await harness.resolve.compareWithLive(captured.refKey)
  assert.equal(compare.refKey, captured.refKey)
  assert.equal(compare.snapshotSource, 'snapshot')
  assert.equal(compare.snapshotContent, snapshotText)
  assert.equal(compare.liveContent, liveText)
  assert.equal(compare.liveFileMissing, false)
  assert.equal((await harness.resolve.getContent(captured.refKey)).content, snapshotText, 'comparing must not refresh the snapshot')
})

test('the session index lists references and per-project usage for the drawer', async () => {
  const harness = createHarness(null)
  harness.write('src/a.ts', 'export const a = 1\n')
  harness.write('src/b.ts', 'export const b = 2\n')
  const first = await harness.capture(requestFor('src/a.ts', { startLine: 2, endLine: 4 }))
  await harness.capture(requestFor('src/b.ts'))

  const summaries = harness.resolve.listBySession(PROJECT_ID, SESSION_ID)
  assert.equal(summaries.length, 2)
  const summary = summaries.find((item) => item.refKey === first.refKey)
  assert.equal(summary.sourcePath, 'src/a.ts')
  assert.equal(summary.lineAnchor, 'L2-4')
  assert.equal(summary.captureState, 'ok')
  assert.equal(summary.storageType, 'blob')
})

test.after(() => {
  // WAL 句柄不先关，Windows 上整个临时目录会 EPERM 删不掉。
  for (const index of openedIndexes) {
    try {
      index.close()
    } catch {}
  }
  try {
    rmSync(workspace, { recursive: true, force: true })
  } catch {}
})
