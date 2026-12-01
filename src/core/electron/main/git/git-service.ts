import type {
  GitOperationRequest,
  GitOperationResult,
  GitProjectConfigKey,
  GitProjectConfigSnapshot,
  GitProjectConfigUpdateRequest,
  GitProjectConfigUpdateResult,
  GitStashActionRequest,
  GitStashActionResult,
  GitStashDetailsResult,
  GitStashEntry,
  GitStashFileEntry,
  GitStashListResult,
  GitStashSaveRequest,
  GitStashSaveResult,
  GitStatusOptimizationRequest,
  GitStatusOptimizationResult,
  GitStatusOptimizationState,
} from '../../../shared/types'
import { type MainLocale, translateMain } from '../mainI18n'
import { createGitCommandRunner, DEFAULT_GIT_OPERATION_TIMEOUT_MS, DEFAULT_GIT_OUTPUT_LIMIT_BYTES, formatGitCommand, normalizeGitOperationOutput } from './git-command'
import { createGitFileOperations } from './git-file-operations'
import { isValidGitBranchName, normalizeGitOperationRequest } from './git-operation-request'
import { listGitRepositories } from './git-repositories'
import { createGitSnapshotReader } from './git-snapshot'
import { createGitSnapshotDedupe } from './git-snapshot-dedupe'

type GitServiceDependencies = {
  getDefaultWslDistro: () => string
  getLocale: () => MainLocale
}

const MAX_GIT_STASH_FILES = 200

// 解析 git stash show --name-status -z：token 依次为 状态、路径（R/C 后跟原路径与新路径）。
export function parseGitStashNameStatus(raw: string): { files: GitStashFileEntry[]; truncated: boolean } {
  const tokens = raw.replace(/\r/g, '').split('\x00')
  const files: GitStashFileEntry[] = []
  let index = 0
  while (index < tokens.length) {
    const rawStatus = tokens[index++]?.trim() ?? ''
    if (!rawStatus) continue
    const status = rawStatus.charAt(0).toUpperCase()
    const path = tokens[index++]
    if (!path) break
    if (status === 'R' || status === 'C') {
      const nextPath = tokens[index++]
      files.push({ path: nextPath || path, status })
    } else {
      files.push({ path, status })
    }
    if (files.length >= MAX_GIT_STASH_FILES) return { files, truncated: true }
  }
  return { files, truncated: false }
}

// 解析 git stash list --format=%gd%x00%cI%x00%gs：每行一条，字段以 NUL 分隔。
export function parseGitStashList(raw: string): GitStashEntry[] {
  const entries: GitStashEntry[] = []
  for (const line of raw.replace(/\r/g, '').split('\n')) {
    if (!line) continue
    const [ref = '', date = '', ...subjectParts] = line.split('\x00')
    const match = ref.trim().match(/^stash@\{(\d+)\}$/)
    if (!match) continue
    entries.push({
      index: Number(match[1]),
      ref: `stash@{${match[1]}}`,
      subject: subjectParts.join('\x00').trim(),
      ...(date.trim() ? { date: date.trim() } : {}),
    })
  }
  return entries
}

// 预检判定用变更文件上限：状态解析本身全量进行，这里只是不让展示截断影响判定。
const GIT_PRECHECK_CHANGED_FILES_LIMIT = 100_000

export function createGitService(deps: GitServiceDependencies) {
  const getDefaultWslDistro = () => deps.getDefaultWslDistro() || 'Ubuntu'
  const gitCommandRunner = createGitCommandRunner({ getDefaultWslDistro })
  const { runGitCommand, runGitCommandSequence } = gitCommandRunner
  const { readGitRefOid, readRecentCommits, readCommitHistoryPage, readGitRepositorySnapshot } = createGitSnapshotReader(gitCommandRunner)
  // 快照 in-flight 去重（阶段 3 §4.1）：只读并发共享，mutation 写入口失效；light 与 full 不互享。
  const gitSnapshotDedupe = createGitSnapshotDedupe({ readGitRepositorySnapshot, getDefaultWslDistro })
  const readGitSnapshotDeduped = gitSnapshotDedupe.readGitSnapshot
  const { getGitConflictFile, getGitFileDiff, getGitFileDiffSides, resolveGitConflictFile, setGitFileStage, setGitFilesStage } = createGitFileOperations({
    runner: gitCommandRunner,
    getLocale: deps.getLocale,
    readGitRepositorySnapshot: readGitSnapshotDeduped,
    invalidateGitSnapshot: gitSnapshotDedupe.invalidateGitSnapshot,
  })

  async function runGitOperation(request: GitOperationRequest): Promise<GitOperationResult> {
    const checkedAt = Date.now()
    const { expectedHead, message, operation, remoteName, repoRoot, targetBranch } = normalizeGitOperationRequest(request)

    if (!repoRoot) {
      return {
        repoRoot,
        operation,
        ok: false,
        checkedAt,
        command: '',
        output: 'Repository root is required.',
        exitCode: null,
        error: 'Repository root is required.',
      }
    }

    // 轻量预检快照（O2）：所有 operation 的预检判定只需要 branch/changedFiles/conflicts，
    // 不需要 recentCommits 与 upstreamOid，跳过两条 log 与 upstream oid 可省约一半进程。
    // changedFilesLimit 必须远大于展示上限：超限截断会把 changedFiles 置空，
    // 让大仓库误报 “There are no staged changes to commit.”（pull/merge 的脏工作区判定同理）。
    const snapshot = await readGitSnapshotDeduped(repoRoot, 'precheck', { lightweight: true, changedFilesLimit: GIT_PRECHECK_CHANGED_FILES_LIMIT })
    if (!snapshot.isGitRepository) {
      const reason = snapshot.error || translateMain(deps.getLocale(), 'git.notARepository')
      return {
        repoRoot: snapshot.repoRoot || repoRoot,
        operation,
        ok: false,
        checkedAt,
        command: '',
        output: reason,
        exitCode: null,
        error: reason,
      }
    }
    const resolvedRepoRoot = snapshot.repoRoot

    const currentBranch = snapshot.branch.current
    const hasConflicts = snapshot.changedFiles.some((file) => file.scope === 'conflicted')
    const hasWorkingTreeChanges = snapshot.changedFiles.length > 0
    const branchUpstream = snapshot.branch.upstream
    const hasUpstream = Boolean(branchUpstream)
    const upstreamGone = snapshot.branch.upstreamGone
    const localBranchSet = new Set(snapshot.branch.localBranches)
    const remoteBranchSet = new Set(snapshot.branch.remoteBranches)
    let skipReason: string | null = null
    let skipCode: GitOperationResult['skipReason']
    let args: string[] = []
    let commandSequence: string[][] | null = null
    let resolvedTargetBranch = targetBranch

    const setSkipReason = (code: GitOperationResult['skipReason'], fallback: string) => {
      skipCode = code
      skipReason = fallback
    }

    // switch / switch-stash 共用的目标解析：返回按顺序执行的 switch 命令列表，失败时已写入 skipReason。
    const planSwitchCommands = (): string[][] | null => {
      if (hasConflicts) {
        setSkipReason('conflicts-present', 'Resolve conflicts before switching branch.')
        return null
      }
      if (!targetBranch) {
        setSkipReason('target-required', 'Select a branch to switch to.')
        return null
      }
      if (targetBranch === currentBranch) {
        setSkipReason('already-on-target', 'Already on the selected branch.')
        return null
      }

      if (localBranchSet.has(targetBranch)) {
        return [['switch', targetBranch]]
      }

      const remoteMatch = targetBranch.match(/^([^/]+)\/(.+)$/)
      if (!remoteMatch) {
        setSkipReason('target-not-found', 'Target branch must be a local branch name or a remote-qualified branch like origin/feature/x.')
        return null
      }

      const remoteRef = targetBranch
      const localBranchName = remoteMatch[2]
      resolvedTargetBranch = localBranchName

      if (!isValidGitBranchName(localBranchName)) {
        setSkipReason('other', `Invalid local branch name derived from remote ref: ${localBranchName}.`)
        return null
      }

      if (!remoteBranchSet.has(remoteRef)) {
        if (localBranchSet.has(localBranchName)) {
          setSkipReason('other', `Remote branch ${remoteRef} not found, cannot rebind upstream for existing local branch ${localBranchName}.`)
          return null
        }
        setSkipReason('target-not-found', `Remote branch ${remoteRef} not found.`)
        return null
      }

      if (localBranchSet.has(localBranchName)) {
        return [
          ['switch', localBranchName],
          ['branch', `--set-upstream-to=${remoteRef}`, localBranchName],
        ]
      }

      return [['switch', '--track', targetBranch]]
    }

    switch (operation) {
      case 'fetch': {
        args = ['fetch', '--prune', '--tags', '--verbose']
        break
      }
      case 'pull': {
        if (!hasUpstream) {
          setSkipReason('missing-upstream', 'Current branch has no upstream tracking branch.')
          break
        }
        if (upstreamGone) {
          setSkipReason('upstream-gone', `Upstream branch ${branchUpstream} is gone. Push with -u to recreate tracking.`)
          break
        }
        if (hasConflicts) {
          setSkipReason('conflicts-present', 'Resolve conflicts before pull.')
          break
        }
        if (hasWorkingTreeChanges) {
          setSkipReason('dirty-worktree', 'Working tree is not clean. Commit, stash, or discard changes before pull.')
          break
        }
        if (snapshot.branch.behind <= 0) {
          setSkipReason('nothing-to-pull', 'No incoming commits to pull.')
          break
        }
        args = ['pull', '--ff-only']
        break
      }
      case 'push': {
        if (hasConflicts) {
          setSkipReason('conflicts-present', 'Resolve conflicts before push.')
          break
        }
        if (!currentBranch || currentBranch === 'DETACHED') {
          setSkipReason('detached-head', 'Detached HEAD cannot be pushed.')
          break
        }
        if (hasUpstream && !upstreamGone && snapshot.branch.ahead <= 0) {
          setSkipReason('nothing-to-push', 'No outgoing commits to push.')
          break
        }
        args = hasUpstream && !upstreamGone ? ['push'] : ['push', '-u', 'origin', currentBranch]
        break
      }
      case 'merge': {
        if (hasConflicts) {
          setSkipReason('conflicts-present', 'Resolve conflicts before merge.')
          break
        }
        if (hasWorkingTreeChanges) {
          setSkipReason('dirty-worktree', 'Working tree is not clean. Commit, stash, or discard changes before merge.')
          break
        }
        if (!targetBranch) {
          setSkipReason('target-required', 'Select a branch to merge from.')
          break
        }
        if (targetBranch === currentBranch) {
          setSkipReason('target-is-current', 'Cannot merge current branch into itself.')
          break
        }
        args = ['merge', '--no-edit', targetBranch]
        break
      }
      case 'switch': {
        const commands = planSwitchCommands()
        if (!commands) break
        if (commands.length === 1) {
          args = commands[0]
        } else {
          commandSequence = commands
        }
        break
      }
      case 'switch-stash': {
        if (!hasWorkingTreeChanges) {
          setSkipReason('clean-worktree', 'Working tree is clean, nothing to stash. Use switch instead.')
          break
        }
        const commands = planSwitchCommands()
        if (!commands) break
        commandSequence = [['stash', 'push', '--include-untracked', '-m', `ide: stash before switching to ${resolvedTargetBranch}`], ...commands]
        break
      }
      case 'stash-pop': {
        if (hasConflicts) {
          setSkipReason('conflicts-present', 'Resolve conflicts before restoring the stash.')
          break
        }
        if (hasWorkingTreeChanges) {
          setSkipReason('dirty-worktree', 'Working tree is not clean. Commit, stash, or discard changes before restoring the stash.')
          break
        }
        if (!snapshot.hasStash) {
          setSkipReason('no-stash', 'No stash entry to restore.')
          break
        }
        args = ['stash', 'pop']
        break
      }
      case 'commit': {
        if (hasConflicts) {
          setSkipReason('conflicts-present', 'Resolve conflicts before committing.')
          break
        }
        if (!message) {
          setSkipReason('other', 'Commit message is required.')
          break
        }
        if (!snapshot.changedFiles.some((file) => file.staged)) {
          setSkipReason('other', 'There are no staged changes to commit.')
          break
        }
        args = ['commit', '-m', message]
        break
      }
      case 'undo-commit': {
        if (!expectedHead || snapshot.branch.oid !== expectedHead) {
          setSkipReason('other', 'The latest commit changed, so undo is no longer available.')
          break
        }
        args = ['reset', '--soft', 'HEAD^']
        break
      }
      case 'create-remote-branch': {
        if (!currentBranch || currentBranch === 'DETACHED') {
          setSkipReason('detached-head', 'Detached HEAD cannot create remote branch.')
          break
        }
        if (!targetBranch) {
          setSkipReason('target-required', 'Enter branch name to create on remote.')
          break
        }
        if (!isValidGitBranchName(targetBranch)) {
          setSkipReason('other', 'Invalid branch name.')
          break
        }

        const remoteCandidates = new Set(snapshot.branch.remoteBranches)
        const remoteRef = `${remoteName}/${targetBranch}`
        if (remoteCandidates.has(remoteRef)) {
          setSkipReason('already-on-target', 'Remote branch already exists.')
          break
        }

        args = ['push', '--set-upstream', remoteName, `${currentBranch}:${targetBranch}`]
        break
      }
      case 'create-local-branch': {
        if (!targetBranch) {
          setSkipReason('target-required', 'Enter local branch name to create.')
          break
        }
        if (!isValidGitBranchName(targetBranch)) {
          setSkipReason('other', 'Invalid branch name.')
          break
        }
        if (snapshot.branch.localBranches.includes(targetBranch)) {
          setSkipReason('already-on-target', 'Local branch already exists.')
          break
        }
        const remoteRef = `${remoteName}/${targetBranch}`
        if (snapshot.branch.remoteBranches.includes(remoteRef)) {
          args = ['branch', '--track', targetBranch, remoteRef]
          break
        }
        args = ['branch', targetBranch]
        break
      }
      case 'delete-local-branch': {
        if (!targetBranch) {
          setSkipReason('target-required', 'Select local branch to delete.')
          break
        }
        if (targetBranch === currentBranch) {
          setSkipReason('target-is-current', 'Cannot delete current branch.')
          break
        }
        if (!snapshot.branch.localBranches.includes(targetBranch)) {
          setSkipReason('target-not-found', 'Local branch not found.')
          break
        }
        args = ['branch', '-d', targetBranch]
        break
      }
      case 'set-upstream': {
        if (!currentBranch || currentBranch === 'DETACHED') {
          setSkipReason('detached-head', 'Detached HEAD cannot set upstream.')
          break
        }
        if (!targetBranch) {
          setSkipReason('target-required', 'Select upstream branch to set.')
          break
        }
        const remoteRef = targetBranch.includes('/') ? targetBranch : `${remoteName}/${targetBranch}`
        if (!remoteBranchSet.has(remoteRef)) {
          setSkipReason('target-not-found', `Remote branch ${remoteRef} not found. Run fetch first or verify remote name.`)
          break
        }
        args = ['branch', `--set-upstream-to=${remoteRef}`, currentBranch]
        break
      }
      // Stash 操作走独立 stash IPC，仅作为日志条目使用，不进入通用操作执行链路。
      case 'stash-apply':
      case 'stash-drop':
      case 'stash-save': {
        return {
          repoRoot: resolvedRepoRoot,
          operation,
          ok: false,
          checkedAt,
          command: '',
          output: `Unsupported git operation: ${operation}`,
          exitCode: null,
          error: 'Unsupported git operation.',
        }
      }
      default: {
        const unreachable: never = operation
        return {
          repoRoot: resolvedRepoRoot,
          operation: unreachable,
          ok: false,
          checkedAt,
          command: '',
          output: `Unsupported git operation: ${String(unreachable)}`,
          exitCode: null,
          error: 'Unsupported git operation.',
        }
      }
    }

    if (skipReason) {
      return {
        repoRoot: resolvedRepoRoot,
        operation,
        ok: false,
        checkedAt,
        command: '',
        output: skipReason,
        exitCode: null,
        skipped: true,
        ...(skipCode ? { skipReason: skipCode } : {}),
        error: skipReason,
        targetBranch: resolvedTargetBranch,
      }
    }

    let ok: boolean
    let output: string
    let exitCode: number | null
    let command: string
    let error: string | undefined
    let commitHead: string | undefined

    // mutation 执行点失效（规则 3）：执行前 bump generation，
    // 在途旧快照只服务已在等待的调用方；执行后的 renderer finally 完整刷新是唯一权威刷新。
    await gitSnapshotDedupe.invalidateGitSnapshot(resolvedRepoRoot)

    if (commandSequence && commandSequence.length > 0) {
      const sequenceResult = await runGitCommandSequence(resolvedRepoRoot, commandSequence, `op:${operation}`)
      ok = sequenceResult.ok
      output = sequenceResult.output
      exitCode = sequenceResult.exitCode
      command = sequenceResult.command
      error = sequenceResult.error
    } else {
      const execution = await runGitCommand(
        resolvedRepoRoot,
        args,
        {
          stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
          stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
          timeoutMs: DEFAULT_GIT_OPERATION_TIMEOUT_MS,
        },
        `op:${operation}`,
      )
      output = normalizeGitOperationOutput(execution.stdout, execution.stderr, {
        stdoutLimit: execution.stdoutLimit,
        stderrLimit: execution.stderrLimit,
      })
      ok = execution.code === 0
      exitCode = execution.code
      command = formatGitCommand(args)
      error = ok ? undefined : output
    }

    if (ok && operation === 'commit') {
      // O1：commit 成功后只需要新 HEAD 的 OID 作为 commitHead（undo 校验用），不再读完整快照。
      // rev-parse 失败（空仓库等理论路径）时 commitHead 缺省，与原 afterSnapshot.branch.oid 行为一致。
      commitHead = await readGitRefOid(resolvedRepoRoot, 'HEAD', 'after-commit:rev-parse-head')
    }

    return {
      repoRoot: resolvedRepoRoot,
      operation,
      ok,
      checkedAt,
      command,
      output,
      exitCode,
      error,
      ...(commitHead ? { commitHead } : {}),
      targetBranch: resolvedTargetBranch,
    }
  }

  // 恢复暂存前的详情读取（按需调用，不参与快照刷新）：标题 + 将被恢复的文件清单。
  async function getGitStashDetails(repoRootInput: string): Promise<GitStashDetailsResult> {
    const repoRoot = (repoRootInput || '').trim()
    if (!repoRoot) {
      return { repoRoot, ok: false, files: [], error: 'Repository root is required.' }
    }

    const stashRef = await runGitCommand(repoRoot, ['rev-parse', '--verify', 'refs/stash'])
    if (stashRef.code !== 0) {
      return { repoRoot, ok: true, files: [] }
    }

    const [subjectResult, includeUntrackedResult] = await Promise.all([runGitCommand(repoRoot, ['stash', 'list', '-1', '--format=%s']), runGitCommand(repoRoot, ['stash', 'show', '--include-untracked', '--name-status', '-z'])])
    // 旧版 git 不支持 stash show --include-untracked，退化为仅已跟踪文件。
    const filesResult = includeUntrackedResult.code === 0 ? includeUntrackedResult : await runGitCommand(repoRoot, ['stash', 'show', '--name-status', '-z'])
    if (filesResult.code !== 0) {
      return {
        repoRoot,
        ok: false,
        files: [],
        error: normalizeGitOperationOutput(filesResult.stdout, filesResult.stderr),
      }
    }

    const subject = subjectResult.code === 0 ? subjectResult.stdout.replace(/\r/g, '').trim() : ''
    const { files, truncated } = parseGitStashNameStatus(filesResult.stdout)
    return {
      repoRoot,
      ok: true,
      files,
      ...(subject ? { subject } : {}),
      ...(truncated ? { truncated } : {}),
    }
  }

  // stash 列表与单条 apply/pop/drop：只读列表随面板刷新调用，动作执行后失效快照缓存。
  async function listGitStashes(repoRootInput: string): Promise<GitStashListResult> {
    const repoRoot = (repoRootInput || '').trim()
    if (!repoRoot) {
      return { repoRoot, ok: false, entries: [], error: 'Repository root is required.' }
    }
    const result = await runGitCommand(repoRoot, ['stash', 'list', '--format=%gd%x00%cI%x00%gs'])
    if (result.code !== 0) {
      return { repoRoot, ok: false, entries: [], error: normalizeGitOperationOutput(result.stdout, result.stderr) }
    }
    return { repoRoot, ok: true, entries: parseGitStashList(result.stdout) }
  }

  async function runGitStashAction(request: GitStashActionRequest): Promise<GitStashActionResult> {
    const repoRoot = (request.repoRoot || '').trim()
    const index = request.index
    const action = request.action
    const base = { repoRoot, index, action }
    if (!repoRoot) return { ...base, ok: false, output: '', error: 'Repository root is required.' }
    const validAction = action === 'apply' || action === 'pop' || action === 'drop'
    if (!validAction || !Number.isInteger(index) || index < 0 || index > 999) {
      return { ...base, ok: false, output: '', error: 'Invalid stash action request.' }
    }

    const commandArgs = ['stash', action, `stash@{${index}}`]
    const execution = await runGitCommand(repoRoot, commandArgs)
    await gitSnapshotDedupe.invalidateGitSnapshot(repoRoot)
    const output = normalizeGitOperationOutput(execution.stdout, execution.stderr)
    const trace = { command: formatGitCommand(commandArgs), exitCode: execution.code, checkedAt: Date.now() }
    return { ...base, ok: execution.code === 0, output, ...trace, ...(execution.code === 0 ? {} : { error: output }) }
  }

  // 保存当前工作区改动为新的 stash 记录；includeUntracked 时一并暂存未跟踪文件。
  async function saveGitStash(request: GitStashSaveRequest): Promise<GitStashSaveResult> {
    const repoRoot = (request.repoRoot || '').trim()
    const message = (request.message || '').trim().slice(0, 200)
    const base = { repoRoot, created: false, output: '' }
    if (!repoRoot) return { ...base, ok: false, error: 'Repository root is required.' }

    const args = ['stash', 'push']
    if (request.includeUntracked) args.push('--include-untracked')
    if (message) args.push('-m', message)
    const execution = await runGitCommand(repoRoot, args, {
      stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      timeoutMs: DEFAULT_GIT_OPERATION_TIMEOUT_MS,
    })
    await gitSnapshotDedupe.invalidateGitSnapshot(repoRoot)
    const output = normalizeGitOperationOutput(execution.stdout, execution.stderr)
    const trace = { command: formatGitCommand(args), exitCode: execution.code, checkedAt: Date.now() }
    if (execution.code !== 0) {
      return { ...base, ok: false, error: output, output, ...trace }
    }
    const created = !/No local changes to save/i.test(output)
    return { repoRoot, ok: true, created, output, ...trace }
  }

  // 大仓库 status 加速（阶段 6 §7）：opt-in，读写仓库本地 Git 配置。
  // 全部走 --local：仓库外会直接失败，绝不写入全局/系统配置（plan 1.2 红线）。
  // -uall 保持不变（不降级为 -uno）。
  const STATUS_OPTIMIZATION_KEYS = {
    untrackedCache: 'core.untrackedCache',
    fsmonitor: 'core.fsmonitor',
  } as const

  function parseGitConfigBoolean(value: string): boolean {
    return /^(true|1|on|yes)$/i.test(value.trim())
  }

  async function readGitConfigLocalBoolean(repoRoot: string, key: string): Promise<boolean> {
    const result = await runGitCommand(repoRoot, ['config', '--local', '--get', key])
    if (result.code !== 0) return false
    const value = result.stdout.replace(/\r/g, '').trim()
    return value ? parseGitConfigBoolean(value) : false
  }

  async function getGitStatusOptimization(repoRoot: string): Promise<GitStatusOptimizationState> {
    const trimmed = repoRoot.trim()
    if (!trimmed) {
      return { repoRoot, untrackedCache: false, fsmonitor: false, error: 'Repository root is required.' }
    }
    const untrackedCache = await readGitConfigLocalBoolean(trimmed, STATUS_OPTIMIZATION_KEYS.untrackedCache)
    const fsmonitor = await readGitConfigLocalBoolean(trimmed, STATUS_OPTIMIZATION_KEYS.fsmonitor)
    return { repoRoot: trimmed, untrackedCache, fsmonitor }
  }

  async function setGitStatusOptimization(request: GitStatusOptimizationRequest): Promise<GitStatusOptimizationResult> {
    const repoRoot = request.repoRoot.trim()
    if (!repoRoot) {
      return { repoRoot: request.repoRoot, ok: false, error: 'Repository root is required.' }
    }
    const updates: Array<[string, boolean]> = []
    if (typeof request.untrackedCache === 'boolean') updates.push([STATUS_OPTIMIZATION_KEYS.untrackedCache, request.untrackedCache])
    if (typeof request.fsmonitor === 'boolean') updates.push([STATUS_OPTIMIZATION_KEYS.fsmonitor, request.fsmonitor])
    if (updates.length === 0) {
      const state = await getGitStatusOptimization(repoRoot)
      return { repoRoot, ok: !state.error, state, error: state.error }
    }
    for (const [key, value] of updates) {
      const execution = await runGitCommand(repoRoot, ['config', '--local', key, value ? 'true' : 'false'])
      if (execution.code !== 0) {
        return {
          repoRoot,
          ok: false,
          error: normalizeGitOperationOutput(execution.stdout, execution.stderr),
        }
      }
    }
    const state = await getGitStatusOptimization(repoRoot)
    return { repoRoot, ok: true, state }
  }

  // 项目级 Git 配置：只用 --local 读写，未设置的项回退全局展示；绝不写全局配置。
  const PROJECT_CONFIG_KEYS: readonly GitProjectConfigKey[] = ['user.name', 'user.email', 'remote.origin.url', 'core.autocrlf']

  async function readGitLocalConfigMap(repoRoot: string): Promise<Map<string, string>> {
    const result = await runGitCommand(repoRoot, ['config', '--local', '--list', '-z'])
    const map = new Map<string, string>()
    if (result.code !== 0) return map
    for (const entry of result.stdout.replace(/\r/g, '').split('\x00')) {
      if (!entry) continue
      const separator = entry.indexOf('\n')
      if (separator < 0) map.set(entry, 'true')
      else map.set(entry.slice(0, separator), entry.slice(separator + 1))
    }
    return map
  }

  async function getGitProjectConfig(repoRootInput: string): Promise<GitProjectConfigSnapshot> {
    const repoRoot = (repoRootInput || '').trim()
    if (!repoRoot) return { repoRoot, entries: [], error: 'Repository root is required.' }

    const check = await runGitCommand(repoRoot, ['rev-parse', '--is-inside-work-tree'])
    if (check.code !== 0) {
      return { repoRoot, entries: [], error: normalizeGitOperationOutput(check.stdout, check.stderr) }
    }

    const localEntries = await readGitLocalConfigMap(repoRoot)
    const entries = await Promise.all(
      PROJECT_CONFIG_KEYS.map(async (key) => {
        const effective = await runGitCommand(repoRoot, ['config', '--get', key])
        const value = effective.code === 0 ? effective.stdout.replace(/\r/g, '').trim() : ''
        return { key, value, localValue: localEntries.get(key) ?? null }
      }),
    )
    return { repoRoot, entries }
  }

  async function setGitProjectConfig(request: GitProjectConfigUpdateRequest): Promise<GitProjectConfigUpdateResult> {
    const repoRoot = (request.repoRoot || '').trim()
    if (!repoRoot) return { repoRoot, ok: false, error: 'Repository root is required.' }
    if (!PROJECT_CONFIG_KEYS.includes(request.key)) {
      return { repoRoot, ok: false, error: `Unsupported git config key: ${String(request.key)}` }
    }

    const value = (request.value ?? '').trim()
    const execution = value ? await runGitCommand(repoRoot, ['config', '--local', request.key, value]) : await runGitCommand(repoRoot, ['config', '--local', '--unset-all', request.key])
    // --unset-all 在键不存在时以 5 退出，视为已回退全局。
    if (execution.code !== 0 && !(!value && execution.code === 5)) {
      return { repoRoot, ok: false, error: normalizeGitOperationOutput(execution.stdout, execution.stderr) }
    }

    const snapshot = await getGitProjectConfig(repoRoot)
    return { repoRoot, ok: true, snapshot }
  }

  return {
    listGitRepositories,
    readRecentCommits,
    readCommitHistoryPage,
    readGitRepositorySnapshot: readGitSnapshotDeduped,
    getGitStatusOptimization,
    setGitStatusOptimization,
    getGitProjectConfig,
    setGitProjectConfig,
    runGitOperation,
    getGitStashDetails,
    listGitStashes,
    runGitStashAction,
    saveGitStash,
    setGitFileStage,
    setGitFilesStage,
    getGitFileDiff,
    getGitFileDiffSides,
    getGitConflictFile,
    resolveGitConflictFile,
  }
}

export type GitService = ReturnType<typeof createGitService>
