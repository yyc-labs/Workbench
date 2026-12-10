import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { resolveProjectRoot, ProjectRootError } = loadTsModule('src/core/application/project/resolve-project-root.ts')
const { createWindowsEnvironment } = loadTsModule('src/core/infrastructure/environment/windows.ts')
const environment = createWindowsEnvironment()
const fs = environment.fs

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'yw-root-')).replace(/\\/g, '/')
  cleanup.push(dir)
  return dir
}
const cleanup = []
process.on('exit', () => cleanup.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

test('explicit path wins and is realpath-ed', async () => {
  const root = tempDir()
  await fs.mkdir(`${root}/.yworkbench`)
  const resolved = await resolveProjectRoot({ environment, explicitPath: `${root}/.` })
  // tmpdir 可能是 8.3 短名（如 C:\Users\RUNNER~1）；实现走 fs/promises realpath，只有 native 版本同样展开短名。
  assert.equal(resolved.replace(/\\/g, '/').replace(/\/+$/, ''), realpathSync.native(root).replace(/\\/g, '/'))
})

test('missing explicit path → PROJECT_ROOT_NOT_FOUND', async () => {
  await assert.rejects(resolveProjectRoot({ environment, explicitPath: 'C:/definitely/not/here-9f3a2b' }), (error) => error instanceof ProjectRootError && error.code === 'PROJECT_ROOT_NOT_FOUND')
})

test('walk-up prefers .yworkbench over git root', async () => {
  const root = tempDir()
  await fs.mkdir(`${root}/.git`)
  await fs.mkdir(`${root}/pkg/.yworkbench`)
  const resolved = await resolveProjectRoot({ environment, cwd: `${root}/pkg/deep` })
  assert.equal(resolved.replace(/\\/g, '/'), `${root}/pkg`)
})

test('git root is the fallback', async () => {
  const root = tempDir()
  await fs.mkdir(`${root}/.git`)
  const resolved = await resolveProjectRoot({ environment, cwd: `${root}/sub/dir` })
  assert.equal(resolved.replace(/\\/g, '/'), root)
})

test('no marker anywhere → not found; cross-env without cwd → ambiguous', async () => {
  const root = tempDir()
  await assert.rejects(resolveProjectRoot({ environment, cwd: root }), (error) => error.code === 'PROJECT_ROOT_NOT_FOUND')
  await assert.rejects(resolveProjectRoot({ environment }), (error) => error.code === 'PROJECT_ROOT_AMBIGUOUS')
})
