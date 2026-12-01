import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { createGitFileOperations } = loadTsModule('src/core/electron/main/git/git-file-operations.ts')

const LIGHT_SNAPSHOT = {
  repoRoot: '/repo',
  snapshotKind: 'light',
  isGitRepository: true,
  branch: {},
  changedFiles: [],
  changedFileCount: 0,
  conflictedFileCount: 0,
  hasStash: false,
  recentCommits: [],
  checkedAt: 0,
}

// respond: (args) => { code, stdout?, stderr? }；记录调用序列用于断言批量命令形态
function createOps(respond, options = {}) {
  const calls = []
  const runner = {
    async runGitCommand(cwd, args) {
      calls.push(args)
      const handler = typeof respond === 'function' ? respond(args) : respond
      return { stdout: '', stderr: '', ...handler, code: handler.code ?? 0 }
    },
  }
  let invalidateCount = 0
  const ops = createGitFileOperations({
    runner,
    getLocale: () => 'en',
    readGitRepositorySnapshot: async () => (options.notGit ? { ...LIGHT_SNAPSHOT, isGitRepository: false, error: 'not a repo' } : LIGHT_SNAPSHOT),
    invalidateGitSnapshot: async () => {
      invalidateCount += 1
    },
  })
  return { calls, ops, invalidateCount: () => invalidateCount }
}

test('bulk stage issues one invalidation, one precheck and one batched add command', async () => {
  const { calls, ops, invalidateCount } = createOps({ code: 0 })
  const result = await ops.setGitFilesStage({ repoRoot: '/repo', filePaths: ['a.ts', 'b/c.ts', 'a.ts', '..\\evil.ts', ''], stage: true })
  assert.equal(result.ok, true)
  assert.equal(result.failedCount, 0)
  assert.deepEqual(result.failedPaths, [])
  assert.equal(invalidateCount(), 1)
  const addCalls = calls.filter((args) => args[0] === 'add')
  assert.equal(addCalls.length, 1)
  // 去重 + 非法路径丢弃：仅两个合法路径进入同一条 git add
  assert.deepEqual(addCalls[0], ['add', '--', 'a.ts', 'b/c.ts'])
})

test('bulk stage splits paths into multiple commands when over the argv budget', async () => {
  const paths = Array.from({ length: 1000 }, (_, i) => `dir${i % 7}/file-with-a-somewhat-long-name-${i}.ts`)
  const { calls, ops } = createOps({ code: 0 })
  const result = await ops.setGitFilesStage({ repoRoot: '/repo', filePaths: paths, stage: true })
  assert.equal(result.ok, true)
  const addCalls = calls.filter((args) => args[0] === 'add')
  assert.ok(addCalls.length >= 2)
  // 分块不丢文件、不重排
  assert.deepEqual(
    addCalls.flatMap((args) => args.slice(2)),
    paths,
  )
})

test('bulk unstage falls back restore -> reset as one batch command each', async () => {
  const { calls, ops } = createOps((args) => {
    if (args[0] === 'restore') return { code: 128, stderr: 'fatal: git restore: unknown subcommand' }
    return { code: 0 }
  })
  const result = await ops.setGitFilesStage({ repoRoot: '/repo', filePaths: ['a.ts', 'b.ts'], stage: false })
  assert.equal(result.ok, true)
  assert.equal(calls.filter((args) => args[0] === 'restore').length, 1)
  assert.equal(calls.filter((args) => args[0] === 'reset').length, 1)
  assert.equal(calls.filter((args) => args[0] === 'rm').length, 0)
})

test('bulk stage per-file fallback only marks the truly failing file', async () => {
  const { calls, ops } = createOps((args) => {
    if (args[0] !== 'add') return { code: 0 }
    const isBatch = args.length > 3
    if (isBatch) return { code: 128, stderr: 'fatal: batch rejected' }
    return args.includes('bad.ts') ? { code: 128, stderr: 'fatal: bad.ts' } : { code: 0 }
  })
  const result = await ops.setGitFilesStage({ repoRoot: '/repo', filePaths: ['ok.ts', 'bad.ts'], stage: true })
  assert.equal(result.ok, false)
  assert.equal(result.failedCount, 1)
  assert.deepEqual(result.failedPaths, ['bad.ts'])
  const addCalls = calls.filter((args) => args[0] === 'add')
  assert.equal(addCalls.length, 3) // 1 batch + 2 per-file
})

test('bulk stage on non-git repo fails everything without running add', async () => {
  const { calls, ops } = createOps({ code: 0 }, { notGit: true })
  const result = await ops.setGitFilesStage({ repoRoot: '/repo', filePaths: ['a.ts', 'b.ts'], stage: true })
  assert.equal(result.ok, false)
  assert.equal(result.failedCount, 2)
  assert.equal(result.failedPaths.length, 2)
  assert.equal(calls.length, 0)
})

test('bulk stage rejects empty valid path list', async () => {
  const { ops } = createOps({ code: 0 })
  const result = await ops.setGitFilesStage({ repoRoot: '/repo', filePaths: ['../x', ''], stage: true })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'File path is invalid.')
})
