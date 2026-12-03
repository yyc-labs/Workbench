import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { captureRunCheckpoint, checkpointRefName } = loadTsModule('src/core/electron/main/local-agent/checkpoint.ts')

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

let gitAvailable = true
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' })
} catch {
  gitAvailable = false
}

test('captureRunCheckpoint writes a ref for dirty and clean worktrees', { skip: !gitAvailable }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-checkpoint-'))
  try {
    git(root, ['init', '-q'])
    git(root, ['config', 'user.email', 'agent@test.local'])
    git(root, ['config', 'user.name', 'Agent Test'])
    await writeFile(join(root, 'a.txt'), 'one')
    git(root, ['add', '.'])
    git(root, ['commit', '-qm', 'init'])

    await writeFile(join(root, 'a.txt'), 'two')
    const dirty = await captureRunCheckpoint(root, 'run-dirty')
    assert.equal(dirty.checkpointSkipped, undefined)
    assert.equal(dirty.checkpointError, undefined)
    assert.equal(dirty.checkpointRef, checkpointRefName('run-dirty'))
    assert.match(git(root, ['rev-parse', dirty.checkpointRef]), /^[0-9a-f]{40}$/)

    git(root, ['checkout', '--', 'a.txt'])
    const clean = await captureRunCheckpoint(root, 'run-clean')
    assert.equal(clean.checkpointSkipped, undefined)
    assert.equal(clean.checkpointRef, checkpointRefName('run-clean'))
    assert.match(git(root, ['rev-parse', clean.checkpointRef]), /^[0-9a-f]{40}$/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('captureRunCheckpoint reports not-a-git-repo outside git', { skip: !gitAvailable }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-checkpoint-nogit-'))
  try {
    const capture = await captureRunCheckpoint(root, 'run-1')
    assert.equal(capture.checkpointSkipped, 'not-a-git-repo')
    assert.equal(capture.checkpointRef, undefined)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
