import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createGitFileOperations } = loadTsModule('src/core/electron/main/git/git-file-operations.ts')

function runGit(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

function createConflictedRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'wb-git-conflict-limit-'))
  t.after(() => {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // Windows 偶发只读文件清理失败不影响测试结论
    }
  })
  runGit(root, 'init', '-b', 'main')
  runGit(root, 'config', 'user.email', 'workbench-test@example.com')
  runGit(root, 'config', 'user.name', 'Workbench Test')
  writeFileSync(join(root, 'conflict.txt'), 'base\n')
  runGit(root, 'add', '.')
  runGit(root, 'commit', '-m', 'init')

  runGit(root, 'checkout', '-b', 'incoming')
  writeFileSync(join(root, 'conflict.txt'), 'incoming\n')
  runGit(root, 'commit', '-am', 'incoming')

  runGit(root, 'checkout', 'main')
  writeFileSync(join(root, 'conflict.txt'), 'current\n')
  runGit(root, 'commit', '-am', 'current')

  assert.throws(() => runGit(root, 'merge', 'incoming'))
  return root
}

test('getGitConflictFile 不受快照 changedFiles 展示上限影响', async (t) => {
  const repoRoot = createConflictedRepo(t)
  const runner = {
    runGitCommand: async (cwd, args) => {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
      return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
    },
  }
  const operations = createGitFileOperations({
    runner,
    getLocale: () => 'en',
    // 模拟变更数超过应用上限：快照抑制整个文件列表，但冲突依然真实存在。
    readGitRepositorySnapshot: async () => ({
      repoRoot,
      snapshotKind: 'light',
      isGitRepository: true,
      branch: { current: 'main', ahead: 0, behind: 0, upstreamGone: false, detached: false, localBranches: [], remoteBranches: [] },
      changedFiles: [],
      changedFileCount: 211,
      conflictedFileCount: 1,
      changedFilesSuppressed: true,
      hasStash: false,
      recentCommits: [],
      checkedAt: Date.now(),
    }),
    invalidateGitSnapshot: async () => {},
  })

  const result = await operations.getGitConflictFile({ repoRoot, filePath: 'conflict.txt' })

  assert.equal(result.ok, true, result.error || result.output)
  assert.equal(result.hasConflictMarkers, true)
  assert.deepEqual(
    result.stageContents.map((stage) => stage.stage),
    [1, 2, 3],
  )
  assert.ok(result.stageContents.every((stage) => stage.exists))
})
