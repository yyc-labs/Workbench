import { constants as FsConstants } from 'fs'
import { access, readFile, realpath, stat, writeFile } from 'fs/promises'
import { join } from 'path'
import type {
  GitChangedFile,
  GitConflictFileRequest,
  GitConflictFileResult,
  GitConflictStageContent,
  GitFileDiffRequest,
  GitFileDiffResult,
  GitFileDiffSidesRequest,
  GitFileDiffSidesResult,
  GitRepositorySnapshot,
  GitResolveConflictRequest,
  GitResolveConflictResult,
  GitSetFileStageRequest,
  GitSetFileStageResult,
  GitSetFilesStageRequest,
  GitSetFilesStageResult,
} from '../../../shared/types'
import { type MainLocale, translateMain } from '../mainI18n'
import { appendGitOutputLimitNotice, DEFAULT_GIT_OUTPUT_LIMIT_BYTES, formatGitCommand, type GitCommandExecutionResult, type GitCommandRunner, normalizeGitDiffOutput, normalizeGitOperationOutput } from './git-command'

const GIT_DIFF_OUTPUT_LIMIT_BYTES = 512 * 1024
const GIT_CONFLICT_STAGE_OUTPUT_LIMIT_BYTES = 512 * 1024
const GIT_CONFLICT_WORKTREE_MAX_FILE_BYTES = 1024 * 1024
// 全文件 diff 两侧内容上限：超过后回退到 patch 视图，避免把超大文件整段送到 renderer。
const GIT_DIFF_SIDES_MAX_BYTES = 2 * 1024 * 1024

type GitFileOperationDependencies = {
  runner: GitCommandRunner
  getLocale: () => MainLocale
  readGitRepositorySnapshot: (repoRoot: string, traceActionId?: string, options?: { lightweight?: boolean }) => Promise<GitRepositorySnapshot>
  invalidateGitSnapshot: (repoRoot: string) => Promise<void>
}

function firstNonEmptyLine(input: string): string | undefined {
  const lines = input
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
  return lines.find(Boolean)
}

function buildEmptyGitDiffHint(filePath: string, locale: MainLocale, file?: GitChangedFile, eolInfo?: string): string {
  const lines = [translateMain(locale, 'git.noTextualPatchOutput'), translateMain(locale, 'git.diffEmptyHint'), translateMain(locale, 'git.diffEmptyCause'), translateMain(locale, 'git.file', { value: filePath })]

  if (file) {
    lines.push(
      translateMain(locale, 'git.status', {
        scope: file.scope,
        index: file.indexStatus,
        worktree: file.worktreeStatus,
      }),
    )
  }
  if (eolInfo) {
    lines.push(translateMain(locale, 'git.eol', { value: eolInfo }))
  }

  lines.push(translateMain(locale, 'git.confirmCommand'))
  return lines.join('\n')
}

async function fileExistsAtCwd(cwd: string, relativeFilePath: string): Promise<boolean> {
  try {
    const filePath = join(cwd, relativeFilePath)
    await access(filePath, FsConstants.F_OK)
    return true
  } catch {
    return false
  }
}

function normalizeGitRelativePath(input: string): string | null {
  const trimmed = input.trim().replace(/\\/g, '/')
  if (!trimmed) return null
  if (trimmed === '.' || trimmed === '..') return null
  if (trimmed.includes('\0')) return null
  if (trimmed.startsWith('../') || trimmed.includes('/../')) return null
  if (/^[A-Za-z]:\//.test(trimmed)) return null
  if (trimmed.startsWith('/')) return null
  return trimmed
}

async function resolveGitFilePath(repoRoot: string, filePath: string): Promise<string | null> {
  const normalized = normalizeGitRelativePath(filePath)
  if (!normalized) return null
  try {
    const rootRealPath = await realpath(repoRoot)
    const candidatePath = join(rootRealPath, normalized)
    const candidateRealPath = await realpath(candidatePath)
    if (candidateRealPath === rootRealPath || candidateRealPath.startsWith(`${rootRealPath}\\`) || candidateRealPath.startsWith(`${rootRealPath}/`)) {
      return candidateRealPath
    }
    return null
  } catch {
    return null
  }
}

function hasConflictMarker(content: string): boolean {
  const normalized = content.replace(/\r/g, '')
  return normalized.includes('\n<<<<<<< ') || normalized.startsWith('<<<<<<< ')
}

export function createGitFileOperations({ runner, getLocale, readGitRepositorySnapshot, invalidateGitSnapshot }: GitFileOperationDependencies) {
  const { runGitCommand } = runner

  async function readGitFileEolInfo(cwd: string, filePath: string): Promise<string | undefined> {
    const result = await runGitCommand(cwd, ['ls-files', '--eol', '--', filePath])
    if (result.code !== 0) return undefined
    return firstNonEmptyLine(result.stdout)
  }

  // 冲突态必须直接问 git，不能复用快照的 changedFiles：
  // 当仓库变更数超过应用设置的展示上限时，快照会抑制整个文件列表，
  // 此时用列表判断会把真实冲突误判成“未冲突”。
  async function isFileUnmerged(repoRoot: string, filePath: string): Promise<boolean> {
    const result = await runGitCommand(repoRoot, ['ls-files', '--unmerged', '--', filePath], {
      stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
    })
    if (result.code !== 0) return false
    return result.stdout
      .replace(/\r/g, '')
      .split('\n')
      .some((line) => line.trim().length > 0)
  }

  async function readGitShowStageContent(repoRoot: string, filePath: string, stage: 1 | 2 | 3): Promise<GitConflictStageContent> {
    const spec = `:${stage}:${filePath}`
    const args = ['show', '--textconv', spec]
    const execution = await runGitCommand(repoRoot, args, {
      stdoutLimitBytes: GIT_CONFLICT_STAGE_OUTPUT_LIMIT_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
    })
    const normalizedOutput = execution.stdout.replace(/\r/g, '')
    if (execution.code === 0) {
      return {
        stage,
        label: stage === 1 ? 'base' : stage === 2 ? 'ours' : 'theirs',
        exists: true,
        output: normalizedOutput,
        outputLimit: execution.stdoutLimit,
      }
    }

    const stderr = execution.stderr.replace(/\r/g, '').trim()
    const stdout = execution.stdout.replace(/\r/g, '').trim()
    const combined = normalizeGitOperationOutput(stdout, stderr, {
      stdoutLimit: execution.stdoutLimit,
      stderrLimit: execution.stderrLimit,
    })
    const missing = /path '.*' is in the index, but not at stage/i.test(combined) || /exists on disk, but not in '.*'/i.test(combined) || /fatal: bad object/i.test(combined)

    return {
      stage,
      label: stage === 1 ? 'base' : stage === 2 ? 'ours' : 'theirs',
      exists: !missing,
      output: missing ? '' : normalizedOutput,
      outputLimit: execution.stdoutLimit,
      error: missing ? undefined : combined || `git show exited with code ${execution.code ?? 'unknown'}`,
    }
  }

  type GitDiffSideContent = {
    exists: boolean
    output: string
    tooLarge?: boolean
    totalBytes?: number
    error?: string
  }

  async function readGitBlobSide(repoRoot: string, spec: string): Promise<GitDiffSideContent> {
    const execution = await runGitCommand(repoRoot, ['show', '--textconv', spec], {
      stdoutLimitBytes: GIT_DIFF_SIDES_MAX_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
    })
    if (execution.code === 0) {
      return {
        exists: true,
        output: execution.stdout.replace(/\r/g, ''),
        tooLarge: Boolean(execution.stdoutLimit),
        totalBytes: execution.stdoutLimit?.totalBytes,
      }
    }
    const combined = normalizeGitOperationOutput(execution.stdout, execution.stderr, {
      stdoutLimit: execution.stdoutLimit,
      stderrLimit: execution.stderrLimit,
    })
    // 新增/删除文件时对应对象本来就不存在，按空内容处理；其余失败显式报错。
    const missing = /path '.*' (?:does not exist|exists on disk, but not in|is in the index, but not at stage)|fatal: bad object|fatal: invalid object name|fatal: ambiguous argument|unknown revision|did not match any/i.test(combined)
    if (missing) return { exists: false, output: '' }
    return { exists: false, output: '', error: combined || `git show exited with code ${execution.code ?? 'unknown'}` }
  }

  async function readWorkingTreeSide(repoRoot: string, filePath: string): Promise<GitDiffSideContent> {
    if (!(await fileExistsAtCwd(repoRoot, filePath))) return { exists: false, output: '' }
    const resolvedPath = await resolveGitFilePath(repoRoot, filePath)
    if (!resolvedPath) return { exists: false, output: '', error: 'Failed to resolve file path safely.' }
    try {
      const fileStat = await stat(resolvedPath)
      if (!fileStat.isFile()) return { exists: false, output: '' }
      if (fileStat.size > GIT_DIFF_SIDES_MAX_BYTES) {
        return { exists: true, output: '', tooLarge: true, totalBytes: fileStat.size }
      }
      const content = await readFile(resolvedPath, { encoding: 'utf-8' })
      return { exists: true, output: content.replace(/\r/g, '') }
    } catch (error) {
      return { exists: false, output: '', error: error instanceof Error ? error.message : String(error) }
    }
  }

  async function getGitConflictFile(request: GitConflictFileRequest): Promise<GitConflictFileResult> {
    const checkedAt = Date.now()
    const repoRoot = request.repoRoot.trim()
    const normalizedFilePath = normalizeGitRelativePath(request.filePath)
    const filePath = normalizedFilePath ?? ''

    if (!repoRoot) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Repository root is required.',
        exitCode: null,
        filePath,
        workingTreeContent: '',
        hasConflictMarkers: false,
        stageContents: [],
        error: 'Repository root is required.',
      }
    }
    if (!normalizedFilePath) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'File path is invalid.',
        exitCode: null,
        filePath: request.filePath.trim(),
        workingTreeContent: '',
        hasConflictMarkers: false,
        stageContents: [],
        error: 'File path is invalid.',
      }
    }

    const snapshot = await readGitRepositorySnapshot(repoRoot, 'file-op', { lightweight: true })
    if (!snapshot.isGitRepository) {
      const reason = snapshot.error || translateMain(getLocale(), 'git.notARepository')
      return {
        repoRoot: snapshot.repoRoot || repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: reason,
        exitCode: null,
        filePath: normalizedFilePath,
        workingTreeContent: '',
        hasConflictMarkers: false,
        stageContents: [],
        error: reason,
      }
    }
    const resolvedRepoRoot = snapshot.repoRoot

    if (!(await isFileUnmerged(resolvedRepoRoot, normalizedFilePath))) {
      return {
        repoRoot: resolvedRepoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Target file is not in conflicted state.',
        exitCode: null,
        filePath: normalizedFilePath,
        workingTreeContent: '',
        hasConflictMarkers: false,
        stageContents: [],
        error: 'Target file is not in conflicted state.',
      }
    }

    const resolvedPath = await resolveGitFilePath(resolvedRepoRoot, normalizedFilePath)
    if (!resolvedPath) {
      return {
        repoRoot: resolvedRepoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Failed to resolve conflicted file path safely.',
        exitCode: null,
        filePath: normalizedFilePath,
        workingTreeContent: '',
        hasConflictMarkers: false,
        stageContents: [],
        error: 'Failed to resolve conflicted file path safely.',
      }
    }

    let workingTreeContent = ''
    try {
      const fileStat = await stat(resolvedPath)
      if (fileStat.size > GIT_CONFLICT_WORKTREE_MAX_FILE_BYTES) {
        return {
          repoRoot: resolvedRepoRoot,
          ok: false,
          checkedAt,
          command: '',
          output: `Conflicted file is too large to load safely. Limit is ${GIT_CONFLICT_WORKTREE_MAX_FILE_BYTES} bytes.`,
          exitCode: null,
          filePath: normalizedFilePath,
          workingTreeContent: '',
          hasConflictMarkers: false,
          stageContents: [],
          error: `Conflicted file is too large to load safely. Limit is ${GIT_CONFLICT_WORKTREE_MAX_FILE_BYTES} bytes.`,
        }
      }
      workingTreeContent = (await readFile(resolvedPath, { encoding: 'utf-8' })).replace(/\r/g, '')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        repoRoot: resolvedRepoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: message,
        exitCode: null,
        filePath: normalizedFilePath,
        workingTreeContent: '',
        hasConflictMarkers: false,
        stageContents: [],
        error: message,
      }
    }

    const stageContents = await Promise.all([readGitShowStageContent(resolvedRepoRoot, normalizedFilePath, 1), readGitShowStageContent(resolvedRepoRoot, normalizedFilePath, 2), readGitShowStageContent(resolvedRepoRoot, normalizedFilePath, 3)])

    const errors = stageContents.map((item) => item.error).filter((item): item is string => Boolean(item))

    const outputParts = [`Loaded conflict for ${normalizedFilePath}.`, errors.length > 0 ? `Some stages failed to load:\n${errors.join('\n')}` : ''].filter(Boolean)

    return {
      repoRoot: resolvedRepoRoot,
      ok: true,
      checkedAt,
      command: `git show --textconv :1:${normalizedFilePath}; git show --textconv :2:${normalizedFilePath}; git show --textconv :3:${normalizedFilePath}`,
      output: outputParts.join('\n'),
      exitCode: 0,
      filePath: normalizedFilePath,
      workingTreeContent,
      hasConflictMarkers: hasConflictMarker(workingTreeContent),
      stageContents,
    }
  }

  async function resolveGitConflictFile(request: GitResolveConflictRequest): Promise<GitResolveConflictResult> {
    const checkedAt = Date.now()
    const repoRoot = request.repoRoot.trim()
    const normalizedFilePath = normalizeGitRelativePath(request.filePath)
    const content = request.content ?? ''
    const markResolved = request.markResolved !== false

    if (!repoRoot) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Repository root is required.',
        exitCode: null,
        error: 'Repository root is required.',
      }
    }
    if (!normalizedFilePath) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'File path is invalid.',
        exitCode: null,
        error: 'File path is invalid.',
      }
    }

    // mutation 入口失效（规则 3）：写入前 bump generation，防止在途旧快照被共享。
    await invalidateGitSnapshot(repoRoot)
    const snapshot = await readGitRepositorySnapshot(repoRoot, 'file-op', { lightweight: true })
    if (!snapshot.isGitRepository) {
      const reason = snapshot.error || translateMain(getLocale(), 'git.notARepository')
      return {
        repoRoot: snapshot.repoRoot || repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: reason,
        exitCode: null,
        error: reason,
      }
    }
    const resolvedRepoRoot = snapshot.repoRoot

    const resolvedPath = await resolveGitFilePath(resolvedRepoRoot, normalizedFilePath)
    if (!resolvedPath) {
      return {
        repoRoot: resolvedRepoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Failed to resolve conflicted file path safely.',
        exitCode: null,
        error: 'Failed to resolve conflicted file path safely.',
      }
    }

    try {
      await writeFile(resolvedPath, content, { encoding: 'utf-8' })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        repoRoot: resolvedRepoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: message,
        exitCode: null,
        error: message,
      }
    }

    if (!markResolved) {
      return {
        repoRoot: resolvedRepoRoot,
        ok: true,
        checkedAt,
        command: `write ${normalizedFilePath}`,
        output: 'Conflict content saved to working tree.',
        exitCode: 0,
      }
    }

    const args = ['add', '--', normalizedFilePath]
    const execution = await runGitCommand(resolvedRepoRoot, args, {
      stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
    })
    const output = normalizeGitOperationOutput(execution.stdout, execution.stderr, {
      stdoutLimit: execution.stdoutLimit,
      stderrLimit: execution.stderrLimit,
    })
    const ok = execution.code === 0
    return {
      repoRoot: resolvedRepoRoot,
      ok,
      checkedAt,
      command: formatGitCommand(args),
      output: ok ? 'Conflict content saved and staged as resolved.' : output,
      exitCode: execution.code,
      error: ok ? undefined : output,
    }
  }

  async function setGitFileStage(request: GitSetFileStageRequest): Promise<GitSetFileStageResult> {
    const checkedAt = Date.now()
    const repoRoot = request.repoRoot.trim()
    const filePath = normalizeGitRelativePath(request.filePath)
    const stage = request.stage

    if (!repoRoot) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Repository root is required.',
        exitCode: null,
        error: 'Repository root is required.',
      }
    }
    if (!filePath) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'File path is invalid.',
        exitCode: null,
        error: 'File path is invalid.',
      }
    }

    // mutation 入口失效（规则 3）：写入前 bump generation，防止在途旧快照被共享。
    await invalidateGitSnapshot(repoRoot)
    const snapshot = await readGitRepositorySnapshot(repoRoot, 'file-op', { lightweight: true })
    if (!snapshot.isGitRepository) {
      const reason = snapshot.error || translateMain(getLocale(), 'git.notARepository')
      return {
        repoRoot: snapshot.repoRoot || repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: reason,
        exitCode: null,
        error: reason,
      }
    }
    const resolvedRepoRoot = snapshot.repoRoot

    if (stage) {
      const args = ['add', '--', filePath]
      const execution = await runGitCommand(resolvedRepoRoot, args, {
        stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
        stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      })
      const output = normalizeGitOperationOutput(execution.stdout, execution.stderr, {
        stdoutLimit: execution.stdoutLimit,
        stderrLimit: execution.stderrLimit,
      })
      const ok = execution.code === 0
      return {
        repoRoot: resolvedRepoRoot,
        ok,
        checkedAt,
        command: formatGitCommand(args),
        output,
        exitCode: execution.code,
        error: ok ? undefined : output,
      }
    }

    const fallbackArgs: string[][] = [
      ['restore', '--staged', '--', filePath],
      ['reset', 'HEAD', '--', filePath],
      ['rm', '--cached', '--', filePath],
    ]

    let lastExecution: GitCommandExecutionResult | null = null
    let lastCommand = ''
    for (const args of fallbackArgs) {
      const execution = await runGitCommand(resolvedRepoRoot, args, {
        stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
        stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      })
      const ok = execution.code === 0
      if (ok) {
        return {
          repoRoot: resolvedRepoRoot,
          ok: true,
          checkedAt,
          command: formatGitCommand(args),
          output: normalizeGitOperationOutput(execution.stdout, execution.stderr, {
            stdoutLimit: execution.stdoutLimit,
            stderrLimit: execution.stderrLimit,
          }),
          exitCode: execution.code,
        }
      }
      lastExecution = execution
      lastCommand = formatGitCommand(args)
    }

    const output = lastExecution
      ? normalizeGitOperationOutput(lastExecution.stdout, lastExecution.stderr, {
          stdoutLimit: lastExecution.stdoutLimit,
          stderrLimit: lastExecution.stderrLimit,
        })
      : 'Unstage operation failed.'
    return {
      repoRoot: resolvedRepoRoot,
      ok: false,
      checkedAt,
      command: lastCommand,
      output,
      exitCode: lastExecution?.code ?? null,
      error: output,
    }
  }

  // 一键暂存/取消暂存批量执行：整批只做一次失效 + 预检快照，git 命令按 argv 长度分块合并，
  // 避免逐文件 IPC 各自带一套 rev-parse/status/for-each-ref 子进程（大仓库下 N×5 次进程开销是主要耗时）。
  const GIT_STAGE_ARGV_CHUNK_BUDGET = 16_000

  function chunkPathsByArgvBudget(paths: string[], budget: number): string[][] {
    const chunks: string[][] = []
    let current: string[] = []
    let used = 0
    for (const p of paths) {
      const cost = p.length + 1
      if (current.length > 0 && used + cost > budget) {
        chunks.push(current)
        current = []
        used = 0
      }
      current.push(p)
      used += cost
    }
    if (current.length > 0) chunks.push(current)
    return chunks
  }

  async function runStageCommand(cwd: string, args: string[]) {
    const execution = await runGitCommand(cwd, args, {
      stdoutLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
    })
    const output = normalizeGitOperationOutput(execution.stdout, execution.stderr, {
      stdoutLimit: execution.stdoutLimit,
      stderrLimit: execution.stderrLimit,
    })
    return { ok: execution.code === 0, output, exitCode: execution.code, command: formatGitCommand(args) }
  }

  async function setGitFilesStage(request: GitSetFilesStageRequest): Promise<GitSetFilesStageResult> {
    const checkedAt = Date.now()
    const repoRoot = request.repoRoot.trim()
    const stage = request.stage
    if (!repoRoot) {
      return { repoRoot, ok: false, checkedAt, command: '', output: 'Repository root is required.', exitCode: null, failedCount: 0, failedPaths: [], error: 'Repository root is required.' }
    }
    const seen = new Set<string>()
    const paths: string[] = []
    for (const input of request.filePaths ?? []) {
      const normalized = normalizeGitRelativePath(input)
      if (!normalized || seen.has(normalized)) continue
      seen.add(normalized)
      paths.push(normalized)
    }
    if (paths.length === 0) {
      return { repoRoot, ok: false, checkedAt, command: '', output: 'File path is invalid.', exitCode: null, failedCount: 0, failedPaths: [], error: 'File path is invalid.' }
    }

    // mutation 入口失效（规则 3）：写入前 bump generation，防止在途旧快照被共享。
    await invalidateGitSnapshot(repoRoot)
    const snapshot = await readGitRepositorySnapshot(repoRoot, 'file-op', { lightweight: true })
    if (!snapshot.isGitRepository) {
      const reason = snapshot.error || translateMain(getLocale(), 'git.notARepository')
      return { repoRoot: snapshot.repoRoot || repoRoot, ok: false, checkedAt, command: '', output: reason, exitCode: null, failedCount: paths.length, failedPaths: paths, error: reason }
    }
    const resolvedRepoRoot = snapshot.repoRoot
    const chunks = chunkPathsByArgvBudget(paths, GIT_STAGE_ARGV_CHUNK_BUDGET)
    const commands: string[] = []
    const outputs: string[] = []
    const failed = new Set<string>()

    const tryBatch = async (prefix: string[], extra: string[] = []): Promise<boolean> => {
      let allOk = true
      for (const chunk of chunks) {
        const run = await runStageCommand(resolvedRepoRoot, [...prefix, ...extra, '--', ...chunk])
        commands.push(run.command)
        if (!run.ok) {
          allOk = false
          outputs.push(run.output)
        }
      }
      return allOk
    }

    let done = false
    if (stage) {
      done = await tryBatch(['add'])
    } else {
      // 与单文件取消暂存同语义的批量版：restore → reset → rm --cached 逐级整批回退，
      // 仅当整批命令全部失败时才逐文件重试，失败文件可精确定位。
      done = (await tryBatch(['restore', '--staged'])) || (await tryBatch(['reset', 'HEAD'])) || (await tryBatch(['rm', '--cached']))
    }

    if (!done) {
      for (const p of paths) {
        const perPathOk = stage
          ? (await runStageCommand(resolvedRepoRoot, ['add', '--', p])).ok
          : (await runStageCommand(resolvedRepoRoot, ['restore', '--staged', '--', p])).ok || (await runStageCommand(resolvedRepoRoot, ['reset', 'HEAD', '--', p])).ok || (await runStageCommand(resolvedRepoRoot, ['rm', '--cached', '--', p])).ok
        if (!perPathOk) failed.add(p)
      }
    }

    const failedPaths = paths.filter((p) => failed.has(p))
    const ok = failedPaths.length === 0
    const output = outputs.length > 0 ? outputs.join('\n') : ok ? `Staged ${paths.length} file(s).` : 'Some files failed to update stage state.'
    return {
      repoRoot: resolvedRepoRoot,
      ok,
      checkedAt,
      command: commands.join(' && '),
      output,
      exitCode: ok ? 0 : null,
      failedCount: failedPaths.length,
      failedPaths,
      error: ok ? undefined : output,
    }
  }

  async function getGitFileDiff(request: GitFileDiffRequest): Promise<GitFileDiffResult> {
    const checkedAt = Date.now()
    const repoRoot = request.repoRoot.trim()
    const filePath = normalizeGitRelativePath(request.filePath)
    const staged = Boolean(request.staged)

    if (!repoRoot) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'Repository root is required.',
        exitCode: null,
        staged,
        error: 'Repository root is required.',
      }
    }
    if (!filePath) {
      return {
        repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: 'File path is invalid.',
        exitCode: null,
        staged,
        error: 'File path is invalid.',
      }
    }

    const snapshot = await readGitRepositorySnapshot(repoRoot, 'file-op', { lightweight: true })
    if (!snapshot.isGitRepository) {
      const reason = snapshot.error || translateMain(getLocale(), 'git.notARepository')
      return {
        repoRoot: snapshot.repoRoot || repoRoot,
        ok: false,
        checkedAt,
        command: '',
        output: reason,
        exitCode: null,
        staged,
        error: reason,
      }
    }
    const resolvedRepoRoot = snapshot.repoRoot

    const changedFile = snapshot.changedFiles.find((file) => file.path === filePath)
    const shouldTryUntrackedFallback = !staged && changedFile?.scope === 'untracked'

    let args = staged ? ['diff', '--cached', '--', filePath] : ['diff', '--', filePath]
    let execution = await runGitCommand(resolvedRepoRoot, args, {
      stdoutLimitBytes: GIT_DIFF_OUTPUT_LIMIT_BYTES,
      stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
    })
    let ok = execution.code === 0
    let output = normalizeGitDiffOutput(appendGitOutputLimitNotice(execution.stdout, execution.stdoutLimit, 'diff output'))
    let errorText = ok
      ? undefined
      : normalizeGitOperationOutput(execution.stdout, execution.stderr, {
          stdoutLimit: execution.stdoutLimit,
          stderrLimit: execution.stderrLimit,
        }) || undefined

    if (shouldTryUntrackedFallback && ok && !output) {
      const existsInWorkingTree = await fileExistsAtCwd(resolvedRepoRoot, filePath)
      if (existsInWorkingTree) {
        const nullDevicePath = process.platform === 'win32' ? 'NUL' : '/dev/null'
        args = ['diff', '--no-index', '--', nullDevicePath, filePath]
        const untrackedDiff = await runGitCommand(resolvedRepoRoot, args, {
          stdoutLimitBytes: GIT_DIFF_OUTPUT_LIMIT_BYTES,
          stderrLimitBytes: DEFAULT_GIT_OUTPUT_LIMIT_BYTES,
        })
        if (untrackedDiff.code === 0 || untrackedDiff.code === 1) {
          execution = untrackedDiff
          ok = true
          output = normalizeGitDiffOutput(appendGitOutputLimitNotice(untrackedDiff.stdout, untrackedDiff.stdoutLimit, 'diff output'))
          errorText = undefined
        }
      }
    }

    if (ok && !output && changedFile && changedFile.scope !== 'conflicted') {
      const eolInfo = await readGitFileEolInfo(resolvedRepoRoot, filePath)
      output = buildEmptyGitDiffHint(filePath, getLocale(), changedFile, eolInfo)
    }

    return {
      repoRoot: resolvedRepoRoot,
      ok,
      checkedAt,
      command: formatGitCommand(args),
      output,
      exitCode: execution.code,
      staged,
      error: errorText,
      outputLimit: execution.stdoutLimit,
    }
  }

  async function getGitFileDiffSides(request: GitFileDiffSidesRequest): Promise<GitFileDiffSidesResult> {
    const checkedAt = Date.now()
    const repoRoot = request.repoRoot.trim()
    const filePath = normalizeGitRelativePath(request.filePath)
    const originalPath = (request.originalPath ? normalizeGitRelativePath(request.originalPath) : filePath) ?? filePath
    const staged = Boolean(request.staged)

    const failed = (root: string, reason: string, targetPath: string): GitFileDiffSidesResult => ({
      repoRoot: root,
      ok: false,
      checkedAt,
      filePath: targetPath,
      staged,
      original: '',
      modified: '',
      binary: false,
      error: reason,
    })

    if (!repoRoot) return failed(repoRoot, 'Repository root is required.', request.filePath.trim())
    if (!filePath) return failed(repoRoot, 'File path is invalid.', request.filePath.trim())

    const snapshot = await readGitRepositorySnapshot(repoRoot, 'file-op', { lightweight: true })
    if (!snapshot.isGitRepository) {
      return failed(snapshot.repoRoot || repoRoot, snapshot.error || translateMain(getLocale(), 'git.notARepository'), filePath)
    }
    const resolvedRepoRoot = snapshot.repoRoot

    const [originalSide, modifiedSide] = await Promise.all([readGitBlobSide(resolvedRepoRoot, staged ? `HEAD:${originalPath}` : `:${originalPath}`), staged ? readGitBlobSide(resolvedRepoRoot, `:${filePath}`) : readWorkingTreeSide(resolvedRepoRoot, filePath)])

    const error = originalSide.error || modifiedSide.error
    if (error) return failed(resolvedRepoRoot, error, filePath)

    if (originalSide.tooLarge || modifiedSide.tooLarge) {
      return {
        repoRoot: resolvedRepoRoot,
        ok: true,
        checkedAt,
        filePath,
        staged,
        original: '',
        modified: '',
        binary: false,
        tooLarge: true,
        totalBytes: Math.max(originalSide.totalBytes ?? 0, modifiedSide.totalBytes ?? 0),
      }
    }

    return {
      repoRoot: resolvedRepoRoot,
      ok: true,
      checkedAt,
      filePath,
      staged,
      original: originalSide.output,
      modified: modifiedSide.output,
      binary: originalSide.output.includes('\u0000') || modifiedSide.output.includes('\u0000'),
    }
  }

  return {
    setGitFileStage,
    setGitFilesStage,
    getGitFileDiff,
    getGitFileDiffSides,
    getGitConflictFile,
    resolveGitConflictFile,
  }
}
