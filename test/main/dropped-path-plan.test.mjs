import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { planDroppedFileSystemPaths } = loadTsModule('src/core/electron/main/file-preview/droppedPathPlan.ts')

test('planDroppedFileSystemPaths routes by filesystem type instead of extension', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'drop-plan-'))
  try {
    const folder = path.join(root, 'demo-project')
    const markdown = path.join(root, 'note.md')
    // 白名单外/无后缀的文件同样属于「非文件夹」，必须走文件预览。
    const unknown = path.join(root, 'archive.zip')
    const noExtension = path.join(root, 'LICENSE')
    await mkdir(folder)
    await writeFile(markdown, '# note')
    await writeFile(unknown, 'zip')
    await writeFile(noExtension, 'license')

    const plan = await planDroppedFileSystemPaths([folder, unknown, noExtension, markdown])
    assert.deepEqual(plan.directoryPaths, [folder])
    assert.deepEqual(plan.filePaths, [unknown, noExtension, markdown])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('planDroppedFileSystemPaths dedupes, trims and ignores missing paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'drop-plan-'))
  try {
    const file = path.join(root, 'a.txt')
    await writeFile(file, 'a')
    const missing = path.join(root, 'gone.txt')

    const plan = await planDroppedFileSystemPaths([' ', file, `  ${file}  `, missing])
    assert.deepEqual(plan.filePaths, [file])
    assert.deepEqual(plan.directoryPaths, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('planDroppedFileSystemPaths returns an empty plan for empty input', async () => {
  assert.deepEqual(await planDroppedFileSystemPaths([]), { filePaths: [], directoryPaths: [] })
})
