import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { HostBackupStore } = loadTsModule('src/core/electron/main/agent-runtime/backup/host-backup-store.ts')

const ref = { agentId: 'qodercn', connectionId: 'c1', projectId: 'p1', sessionId: 's1' }

async function withTemp(fn) {
  const root = await mkdtemp(join(tmpdir(), 'host-backups-'))
  try {
    await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function createStore(root, overrides = {}) {
  let next = 1
  return new HostBackupStore({
    rootDir: join(root, 'backups'),
    now: () => 1000 + next,
    createId: () => `b${next++}`,
    resolveSessionRef: (sessionId) => (sessionId === 's1' ? ref : undefined),
    ...overrides,
  })
}

test('HostBackupStore: 内容唯一命名、元数据完整、可按会话过滤', async () => {
  await withTemp(async (root) => {
    const target = join(root, 'a.txt')
    await writeFile(target, 'old-content', 'utf8')
    const store = createStore(root)
    const result = await store.create({ path: target, sessionId: 's1' })
    assert.ok(result.record)
    assert.equal(result.record.originalPath, target)
    assert.equal(result.record.size, Buffer.byteLength('old-content'))
    assert.equal(result.record.sha256, createHash('sha256').update('old-content').digest('hex'))
    assert.equal(result.record.sessionRef.sessionId, 's1')
    assert.match(result.record.backupPath, /[\\/]backups[\\/]b1\.bak$/)

    assert.equal(await readFile(result.record.backupPath, 'utf8'), 'old-content')
    const listed = await store.list({ sessionRef: ref })
    assert.deepEqual(
      listed.map((item) => item.id),
      ['b1'],
    )
    assert.deepEqual(await store.list({ sessionRef: { ...ref, sessionId: 'other' } }), [])
    assert.deepEqual(await store.list({ originalPath: join(root, 'nope.txt') }), [])

    const got = await store.get('b1')
    assert.equal(got.record.originalPath, target)
    assert.equal(got.size, Buffer.byteLength('old-content'))
    assert.equal(await store.get('../../etc/passwd'), null)
    assert.equal(await store.get('missing'), null)
  })
})

test('HostBackupStore: 同 basename 不冲突，恢复内容与 sha256 一致', async () => {
  await withTemp(async (root) => {
    const first = join(root, 'x', 'same.txt')
    const second = join(root, 'y', 'same.txt')
    await mkdir(join(root, 'x'))
    await mkdir(join(root, 'y'))
    await writeFile(first, 'one', 'utf8')
    await writeFile(second, 'two', 'utf8')
    const store = createStore(root)
    const a = await store.create({ path: first })
    const b = await store.create({ path: second })
    assert.notEqual(a.record.backupPath, b.record.backupPath)
    assert.equal(await readFile(a.record.backupPath, 'utf8'), 'one')
    assert.equal(await readFile(b.record.backupPath, 'utf8'), 'two')
    assert.notEqual(a.record.sha256, b.record.sha256)
  })
})

test('HostBackupStore: 不存在跳过；超大不备份并标记 permanent', async () => {
  await withTemp(async (root) => {
    const store = createStore(root, { maxBackupBytes: 4 })
    const missing = await store.create({ path: join(root, 'missing.txt') })
    assert.equal(missing.skipped, true)

    const big = join(root, 'big.txt')
    await writeFile(big, 'x'.repeat(1100), 'utf8')
    const result = await store.create({ path: big })
    assert.equal(result.permanent, true)
    assert.equal(result.reason, 'too-large')
    assert.equal(result.record, undefined)
  })
})

test('HostBackupStore: 软链接不备份并标记 permanent', async (t) => {
  await withTemp(async (root) => {
    const target = join(root, 'target.txt')
    const link = join(root, 'link.txt')
    await writeFile(target, 'x', 'utf8')
    try {
      await symlink(target, link, 'file')
    } catch {
      t.skip('当前环境不允许创建符号链接')
      return
    }
    const store = createStore(root)
    const result = await store.create({ path: link })
    assert.equal(result.permanent, true)
    assert.equal(result.reason, 'symlink')
  })
})

const { restoreHostBackup } = loadTsModule('src/core/electron/main/agent-runtime/backup/restore-host-backup.ts')

test('restoreHostBackup: 项目内恢复内容一致；未知 id / 越界拒绝', async () => {
  await withTemp(async (root) => {
    const project = join(root, 'proj')
    await mkdir(project)
    const target = join(project, 'a.txt')
    await writeFile(target, 'old', 'utf8')
    const store = createStore(root)
    const created = await store.create({ path: target, sessionId: 's1' })
    await writeFile(target, 'new', 'utf8')

    const result = await restoreHostBackup(store, created.record.id, {
      roots: () => [project],
      realpath: async (path) => path,
      copyFile: async (from, to) => {
        await writeFile(to, await readFile(from, 'utf8'), 'utf8')
      },
    })
    assert.equal(result.ok, true)
    assert.equal(result.restoredPath, target)
    assert.equal(await readFile(target, 'utf8'), 'old')

    assert.equal((await restoreHostBackup(store, 'missing', { roots: () => [project], realpath: async (p) => p, copyFile: async () => {} })).ok, false)
  })
})

test('restoreHostBackup: 项目外需审批，排除路径拒绝', async () => {
  await withTemp(async (root) => {
    const project = join(root, 'proj')
    await mkdir(project)
    const outside = join(root, 'outside.txt')
    await writeFile(outside, 'old', 'utf8')
    const store = createStore(root)
    const created = await store.create({ path: outside })
    const deps = {
      roots: () => [project],
      realpath: async (p) => p,
      copyFile: async () => {},
    }
    assert.equal((await restoreHostBackup(store, created.record.id, deps)).ok, false)

    const approved = await restoreHostBackup(store, created.record.id, { ...deps, approve: async () => true })
    assert.equal(approved.ok, true)

    const excluded = await restoreHostBackup(store, created.record.id, { ...deps, approve: async () => true, isWriteExcluded: () => true })
    assert.equal(excluded.ok, false)
    assert.equal(excluded.error, 'excluded')
  })
})
