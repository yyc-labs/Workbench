import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { collectExternalSessionChanges, computeExternalChangeDiff, countLineDiff } = loadTsModule('src/core/electron/main/agent-runtime/external-changes.ts')

function toolMessage(callId, name, input, status = 'success') {
  return {
    id: `tool:${callId}`,
    role: 'tool',
    content: name,
    at: 10,
    tool: { callId, name, source: 'external', status, ...(status === 'success' ? { protocolStatus: 'completed' } : {}), kind: 'edit', rawInput: input },
  }
}

function snapshotWith(cwd, messages) {
  return { session: { cwd }, messages }
}

test('countLineDiff: 行级增删计数', () => {
  assert.deepEqual(countLineDiff('', 'a\nb\n'), { added: 2, removed: 0 })
  assert.deepEqual(countLineDiff('a\nb\nc\n', 'a\nx\nc\n'), { added: 1, removed: 1 })
})

test('collectExternalSessionChanges: 新建与覆盖分类、行数统计与失败调用过滤', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-external-changes-'))
  try {
    const project = join(root, 'proj')
    await mkdir(join(project, 'src'), { recursive: true })
    const createdPath = join(project, 'src', 'new.ts')
    const editedPath = join(project, 'src', 'edit.ts')
    const backupDir = join(root, 'backups')
    await mkdir(backupDir, { recursive: true })
    await writeFile(createdPath, 'line1\nline2\nline3\n', 'utf8')
    await writeFile(editedPath, 'alpha\nchanged\nomega\n', 'utf8')
    const backupPath = join(backupDir, 'b1.bak')
    await writeFile(backupPath, 'alpha\nbeta\nomega\n', 'utf8')

    const backups = [
      // 覆盖文件：两次写操作对应两次备份（最早一份是会话前内容）。
      { id: 'b1', originalPath: editedPath, backupPath, createdAt: 12, size: 16, sha256: 'x' },
      { id: 'b2', originalPath: editedPath, backupPath, createdAt: 14, size: 16, sha256: 'x' },
      // 新建文件：之后改过一次，只有一次备份 → 写操作数 2 > 备份数 1。
      { id: 'b3', originalPath: createdPath, backupPath, createdAt: 11, size: 16, sha256: 'x' },
    ]

    const snapshot = snapshotWith(project, [
      toolMessage('c1', 'Write', { file_path: createdPath, content: 'line1\n' }),
      toolMessage('c2', 'Edit', { file_path: createdPath, old_string: 'line1', new_string: 'line1\nline2' }),
      toolMessage('c3', 'Edit', { file_path: editedPath, old_string: 'beta', new_string: 'changed' }),
      toolMessage('c4', 'Edit', { file_path: editedPath, old_string: 'alpha', new_string: 'boot' }),
      toolMessage('c5', 'Write', { file_path: editedPath, content: 'alpha\nchanged\nomega\n' }, 'failed'),
      toolMessage('c6', 'Read', { file_path: editedPath }),
    ])

    const changes = await collectExternalSessionChanges(snapshot, backups)
    assert.equal(changes.length, 2)
    const created = changes.find((change) => change.path === 'src/new.ts')
    const edited = changes.find((change) => change.path === 'src/edit.ts')
    assert.equal(created.kind, 'create')
    assert.equal(created.scope, 'project')
    assert.equal(created.added, 3)
    assert.equal(created.removed, 0)
    assert.equal(edited.kind, 'overwrite')
    assert.equal(edited.added, 1)
    assert.equal(edited.removed, 1)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('computeExternalChangeDiff: 新建原为空串，覆盖取最早备份', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-external-diff-'))
  try {
    const project = join(root, 'proj')
    await mkdir(project, { recursive: true })
    const filePath = join(project, 'a.ts')
    await writeFile(filePath, 'new\n', 'utf8')
    const backupPath = join(root, 'a.bak')
    await writeFile(backupPath, 'old\n', 'utf8')
    const backups = [{ id: 'b1', originalPath: filePath, backupPath, createdAt: 10, size: 4, sha256: 'x' }]

    const created = await computeExternalChangeDiff({ cwd: project, filePath: 'a.ts', kind: 'create', backups })
    assert.equal(created.ok, true)
    assert.equal(created.original, '')
    assert.equal(created.modified, 'new\n')
    assert.equal(created.backupMissing, false)

    const overwritten = await computeExternalChangeDiff({ cwd: project, filePath: 'a.ts', kind: 'overwrite', backups })
    assert.equal(overwritten.ok, true)
    assert.equal(overwritten.original, 'old\n')
    assert.equal(overwritten.modified, 'new\n')

    const missing = await computeExternalChangeDiff({ cwd: project, filePath: 'a.ts', kind: 'overwrite', backups: [] })
    assert.equal(missing.backupMissing, true)
    assert.equal(missing.original, '')
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
