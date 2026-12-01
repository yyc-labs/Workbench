import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

// 轻量预检（O2）的 skip 语义回归：对照 plan-detail §1.4 预检字段依赖表，
// 用真实临时仓库断言各 operation 的 skip 结论与原实现一致。
const { createGitService, parseGitStashNameStatus } = loadTsModule('src/core/electron/main/git/git-service.ts')

const service = createGitService({ getDefaultWslDistro: () => 'Ubuntu', getLocale: () => 'en' })

function runGit(cwd, ...args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString()
}

function createTempRepo(t, { bare = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wb-git-svc-'))
  t.after(() => {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // Windows 下偶发只读文件清理失败不影响测试结论
    }
  })
  runGit(root, 'init', bare ? '--bare' : '.', ...(bare ? ['-b', 'main'] : ['-b', 'main']))
  if (!bare) {
    runGit(root, 'config', 'user.email', 'workbench-test@example.com')
    runGit(root, 'config', 'user.name', 'Workbench Test')
    writeFileSync(join(root, 'a.txt'), 'hello\n')
    runGit(root, 'add', '.')
    runGit(root, 'commit', '-m', 'init')
  }
  return root
}

test('commit: nothing staged skips (other)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'commit', message: 'x' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'other')
})

test('commit: staged changes commit and commitHead comes from rev-parse HEAD (O1)', async (t) => {
  const repo = createTempRepo(t)
  writeFileSync(join(repo, 'b.txt'), 'new\n')
  runGit(repo, 'add', '.')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'commit', message: 'second' })
  assert.equal(result.ok, true)
  assert.equal(result.commitHead, runGit(repo, 'rev-parse', 'HEAD').trim())
})

test('commit: staged changes beyond the display truncation limit still commit (suppressed snapshot regression)', async (t) => {
  const repo = createTempRepo(t)
  // 变更文件数超过快照展示上限（99）时，预检判定不得依赖被截断置空的 changedFiles。
  for (let i = 0; i < 110; i += 1) {
    writeFileSync(join(repo, `f${i}.txt`), `content ${i}\n`)
  }
  runGit(repo, 'add', '.')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'commit', message: 'bulk' })
  assert.equal(result.ok, true)
  assert.equal(runGit(repo, 'status', '--porcelain').trim(), '')
})

test('pull: missing upstream skips (missing-upstream)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'pull' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'missing-upstream')
})

test('push: upstream set and nothing ahead skips (nothing-to-push)', async (t) => {
  const repo = createTempRepo(t)
  const remote = createTempRepo(t, { bare: true })
  runGit(repo, 'remote', 'add', 'origin', remote)
  runGit(repo, 'push', '-u', 'origin', 'main')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'push' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'nothing-to-push')
})

test('merge: dirty worktree skips (dirty-worktree)', async (t) => {
  const repo = createTempRepo(t)
  writeFileSync(join(repo, 'a.txt'), 'dirty\n')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'merge', targetBranch: 'other' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'dirty-worktree')
})

test('switch: target equals current skips (already-on-target)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'switch', targetBranch: 'main' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'already-on-target')
})

test('switch-stash: clean worktree skips (clean-worktree)', async (t) => {
  const repo = createTempRepo(t)
  runGit(repo, 'branch', 'feature')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'switch-stash', targetBranch: 'feature' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'clean-worktree')
})

test('switch-stash: stashes dirty tree then switches, no commit created', async (t) => {
  const repo = createTempRepo(t)
  runGit(repo, 'branch', 'feature')
  const headBefore = runGit(repo, 'rev-parse', 'HEAD').trim()
  writeFileSync(join(repo, 'a.txt'), 'wip\n')
  writeFileSync(join(repo, 'untracked.txt'), 'new\n')

  const result = await service.runGitOperation({ repoRoot: repo, operation: 'switch-stash', targetBranch: 'feature' })
  assert.equal(result.ok, true)
  assert.equal(runGit(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature')
  assert.equal(runGit(repo, 'status', '--porcelain').trim(), '')
  assert.match(runGit(repo, 'stash', 'list'), /stash@\{0\}/)
  // 两个分支都还停在原提交上：切分支本身不产生提交历史。
  assert.equal(runGit(repo, 'rev-parse', 'refs/heads/feature').trim(), headBefore)
})

test('snapshot: hasStash reflects refs/stash', async (t) => {
  const repo = createTempRepo(t)
  assert.equal((await service.readGitRepositorySnapshot(repo)).hasStash, false)
  writeFileSync(join(repo, 'a.txt'), 'wip\n')
  runGit(repo, 'stash', 'push', '--include-untracked', '-m', 'wip')
  assert.equal((await service.readGitRepositorySnapshot(repo)).hasStash, true)
})

test('stash-pop: no stash skips (no-stash)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'stash-pop' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'no-stash')
})

test('stash-pop: dirty worktree skips (dirty-worktree)', async (t) => {
  const repo = createTempRepo(t)
  writeFileSync(join(repo, 'a.txt'), 'wip\n')
  runGit(repo, 'stash', 'push', '--include-untracked', '-m', 'wip')
  writeFileSync(join(repo, 'b.txt'), 'other\n')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'stash-pop' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'dirty-worktree')
})

test('stash-pop: restores latest stash and drops the entry', async (t) => {
  const repo = createTempRepo(t)
  writeFileSync(join(repo, 'a.txt'), 'wip\n')
  runGit(repo, 'stash', 'push', '--include-untracked', '-m', 'wip')
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'stash-pop' })
  assert.equal(result.ok, true)
  assert.equal(readFileSync(join(repo, 'a.txt'), 'utf8').trim(), 'wip')
  assert.equal(runGit(repo, 'stash', 'list').trim(), '')
})

test('undo-commit: stale expectedHead skips (other)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'undo-commit', expectedHead: 'f'.repeat(40) })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'other')
})

test('create-local-branch: existing local branch skips (already-on-target)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'create-local-branch', targetBranch: 'main' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'already-on-target')
})

test('delete-local-branch: current branch skips (target-is-current)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'delete-local-branch', targetBranch: 'main' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'target-is-current')
})

test('set-upstream: unknown remote ref skips (target-not-found)', async (t) => {
  const repo = createTempRepo(t)
  const result = await service.runGitOperation({ repoRoot: repo, operation: 'set-upstream', targetBranch: 'origin/nope' })
  assert.equal(result.skipped, true)
  assert.equal(result.skipReason, 'target-not-found')
})

test('getGitStashDetails: no stash returns empty list', async (t) => {
  const repo = createTempRepo(t)
  const details = await service.getGitStashDetails(repo)
  assert.equal(details.ok, true)
  assert.deepEqual(details.files, [])
  assert.equal(details.subject, undefined)
})

test('getGitStashDetails: returns subject and file list including untracked', async (t) => {
  const repo = createTempRepo(t)
  writeFileSync(join(repo, 'a.txt'), 'wip\n')
  writeFileSync(join(repo, 'new.txt'), 'new\n')
  runGit(repo, 'stash', 'push', '--include-untracked', '-m', 'wip details')
  const details = await service.getGitStashDetails(repo)
  assert.equal(details.ok, true)
  assert.match(details.subject ?? '', /wip details/)
  const statusByPath = new Map(details.files.map((file) => [file.path, file.status]))
  assert.equal(statusByPath.get('a.txt'), 'M')
  assert.equal(statusByPath.get('new.txt'), 'A')
})

test('parseGitStashNameStatus: parses status, rename pairs and paths with spaces', () => {
  const raw = ['M\x00a.txt\x00', 'R100\x00b.txt\x00b renamed.txt\x00', 'A\x00new file.txt\x00'].join('')
  assert.deepEqual(parseGitStashNameStatus(raw), {
    files: [
      { path: 'a.txt', status: 'M' },
      { path: 'b renamed.txt', status: 'R' },
      { path: 'new file.txt', status: 'A' },
    ],
    truncated: false,
  })
})

test('parseGitStashNameStatus: truncates beyond the file limit', () => {
  const raw = Array.from({ length: 210 }, (_, i) => `M\x00f${i}.txt\x00`).join('')
  const parsed = parseGitStashNameStatus(raw)
  assert.equal(parsed.files.length, 200)
  assert.equal(parsed.truncated, true)
})
