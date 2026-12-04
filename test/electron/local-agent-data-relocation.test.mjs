import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { backupAndClearLegacyStorage, readLocalAgentCleanupState } = loadTsModule('src/core/electron/main/local-agent/data-cleanup.ts')
const { resolveLocalAgentDataRoot, resolveLegacyLocalAgentDataRoot } = loadTsModule('src/core/electron/main/local-agent/data-root.ts')
const { readLocalAgentStorageInfo, relocateLocalAgentStorage } = loadTsModule('src/core/electron/main/local-agent/data-relocation.ts')

async function makeLocation() {
  const root = await mkdtemp(join(tmpdir(), 'agent-relocate-'))
  return { root, dataRoot: join(root, 'home', 'local-agent'), legacyRoot: join(root, 'userData', 'local-agent') }
}

async function seedLegacy(legacyRoot) {
  await mkdir(join(legacyRoot, 'threads', 'proj1', 'thread1'), { recursive: true })
  await writeFile(join(legacyRoot, 'threads', 'proj1', 'thread1', 'messages.jsonl'), '{"a":1}\n', 'utf8')
  await writeFile(join(legacyRoot, 'threads', 'proj1', 'thread1', 'prompt.json'), '{"b":2}', 'utf8')
}

test('data root resolves under home and legacy root under userData', () => {
  assert.equal(resolveLocalAgentDataRoot(join('C:', 'Users', 'demo')), join('C:', 'Users', 'demo', '.yworkbench', 'local-agent'))
  assert.equal(resolveLegacyLocalAgentDataRoot(join('C:', 'appdata', 'ide-electron')), join('C:', 'appdata', 'ide-electron', 'local-agent'))
})

test('relocation copies conversation files and keeps the source intact', async () => {
  const location = await makeLocation()
  try {
    await seedLegacy(location.legacyRoot)
    const result = await relocateLocalAgentStorage(location)
    assert.equal(result.ok, true)
    assert.equal(result.copied, 2)
    assert.equal(result.skipped, 0)
    assert.equal(result.failed.length, 0)
    // 复制后内容一致，且源目录仍然存在（作为回滚托底）。
    const copied = await readFile(join(location.dataRoot, 'threads', 'proj1', 'thread1', 'messages.jsonl'), 'utf8')
    assert.equal(copied, '{"a":1}\n')
    assert.equal(await readFile(join(location.legacyRoot, 'threads', 'proj1', 'thread1', 'messages.jsonl'), 'utf8'), '{"a":1}\n')
    assert.equal(result.info.threadCount, 1)
    assert.equal(result.info.legacyThreadCount, 1)
    assert.equal(result.info.legacyExists, true)
    assert.equal(typeof result.info.lastRelocatedAt, 'number')
  } finally {
    await rm(location.root, { recursive: true, force: true })
  }
})

test('relocation is idempotent and never overwrites newer target files', async () => {
  const location = await makeLocation()
  try {
    await seedLegacy(location.legacyRoot)
    await relocateLocalAgentStorage(location)
    // 目标里的文件在应用继续使用后可能已经更新：重跑必须保留新内容。
    const targetFile = join(location.dataRoot, 'threads', 'proj1', 'thread1', 'messages.jsonl')
    await writeFile(targetFile, '{"a":2}\n', 'utf8')
    const again = await relocateLocalAgentStorage(location)
    assert.equal(again.ok, true)
    assert.equal(again.copied, 0)
    assert.equal(again.skipped, 2)
    assert.equal(await readFile(targetFile, 'utf8'), '{"a":2}\n')
  } finally {
    await rm(location.root, { recursive: true, force: true })
  }
})

test('relocation with no legacy directory reports nothing to copy', async () => {
  const location = await makeLocation()
  try {
    const result = await relocateLocalAgentStorage(location)
    assert.equal(result.ok, true)
    assert.equal(result.copied, 0)
    assert.equal(result.skipped, 0)
    assert.equal(result.info.legacyExists, false)
    assert.equal(result.info.threadCount, 0)
  } finally {
    await rm(location.root, { recursive: true, force: true })
  }
})

test('storage info survives a restart by reading the marker from disk', async () => {
  const location = await makeLocation()
  try {
    await seedLegacy(location.legacyRoot)
    const first = await relocateLocalAgentStorage(location)
    const reread = await readLocalAgentStorageInfo(location)
    assert.equal(reread.lastRelocatedAt, first.info.lastRelocatedAt)
    assert.equal(reread.threadCount, 1)
  } finally {
    await rm(location.root, { recursive: true, force: true })
  }
})

test('relocation never overwrites existing files and leaves no temp copy behind', async () => {
  const location = await makeLocation()
  try {
    await seedLegacy(location.legacyRoot)
    // 目标里已有一份“应用继续写过”的文件，以及上次复制崩溃残留的临时文件。
    const targetDir = join(location.dataRoot, 'threads', 'proj1', 'thread1')
    await mkdir(targetDir, { recursive: true })
    const targetFile = join(targetDir, 'messages.jsonl')
    await writeFile(targetFile, '{"a":2}\n', 'utf8')
    await writeFile(`${targetFile}.relocating`, 'partial', 'utf8')

    const result = await relocateLocalAgentStorage(location)
    assert.equal(result.ok, true)
    assert.equal(result.copied, 1)
    assert.equal(result.skipped, 1)
    // 已存在的目标内容原样保留（手误重复点击不会覆盖）。
    assert.equal(await readFile(targetFile, 'utf8'), '{"a":2}\n')
    // 崩溃残留的临时文件在跳过后被清掉，不堆积。
    const names = await readdir(targetDir)
    assert.deepEqual(
      names.filter((name) => name.endsWith('.relocating')),
      [],
    )
  } finally {
    await rm(location.root, { recursive: true, force: true })
  }
})

test('clearing the old folder backs it up first and only then deletes it', async () => {
  const location = await makeLocation()
  try {
    await seedLegacy(location.legacyRoot)
    const result = await backupAndClearLegacyStorage(location)

    assert.equal(result.ok, true)
    assert.equal(result.cleared, true)
    assert.equal(result.backedUpFiles, 2)
    assert.ok(result.backupPath)
    // 备份内容真实可用（不是空壳）。
    assert.equal(await readFile(join(result.backupPath, 'threads', 'proj1', 'thread1', 'messages.jsonl'), 'utf8'), '{"a":1}\n')
    // 备份完成后旧目录才被删除。
    assert.equal(existsSync(location.legacyRoot), false)
    // 备份位置落盘，重启后设置页仍能显示。
    const state = await readLocalAgentCleanupState(location.dataRoot)
    assert.equal(state.backupPath, result.backupPath)
    assert.equal(state.files, 2)

    // 再点一次：已经没有旧目录，什么都不做，也不产生新备份。
    const again = await backupAndClearLegacyStorage(location)
    assert.equal(again.ok, true)
    assert.equal(again.cleared, false)
    assert.equal(again.backupPath, null)
  } finally {
    await rm(location.root, { recursive: true, force: true })
  }
})
