import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentCheckpointPreview, LocalAgentCheckpointRestoreResult, LocalAgentRunChange } from '../../../shared/localAgent/types'
import { readTextState } from './file-ops'
import { resolveSystemToolCommand } from '../system-tools/system-tool-resolver'

/**
 * Git 基线快照：只负责「命令造成的仓库副作用」的恢复；文件工具改动仍归 undo journal。
 * ref 固定在 refs/local-agent/checkpoints/<runId>，防止 git GC 回收快照对象。
 */

const GIT_TIMEOUT_MS = 15_000
const MAX_UNTRACKED_LIST = 2_000
const MAX_RESTORE_PATHS = 500

type GitResult = { ok: boolean; stdout: string; stderr: string }

function runGit(projectPath: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(resolveSystemToolCommand('git'), args, { cwd: projectPath, timeout: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: stdout.trim(), stderr: stderr.trim() })
    })
  })
}

export function checkpointRefName(runId: string): string {
  return `refs/local-agent/checkpoints/${runId}`
}

export interface CheckpointCapture {
  checkpointRef?: string
  baselineHead?: string
  untrackedAtStart?: string[]
  untrackedTruncated?: boolean
  checkpointSkipped?: 'not-a-git-repo' | 'capture-failed'
  checkpointError?: string
}

/** run 派发前捕获：stash create 有输出用工作区快照，干净仓库退基 HEAD，两种情况都能恢复。 */
export async function captureRunCheckpoint(projectPath: string, runId: string): Promise<CheckpointCapture> {
  const head = await runGit(projectPath, ['rev-parse', 'HEAD'])
  if (!head.ok) return { checkpointSkipped: 'not-a-git-repo' }
  const stash = await runGit(projectPath, ['stash', 'create'])
  // 干净仓库 stash create 成功但没有输出；失败通常意味着冲突/索引异常，退回 HEAD 会丢工作区语义。
  if (!stash.ok) return { checkpointSkipped: 'capture-failed', baselineHead: head.stdout, checkpointError: stash.stderr || 'git stash create failed' }
  const snapshotSha = stash.stdout || head.stdout
  const ref = checkpointRefName(runId)
  const updated = await runGit(projectPath, ['update-ref', '-m', 'local-agent run checkpoint', ref, snapshotSha])
  if (!updated.ok) return { checkpointSkipped: 'capture-failed', baselineHead: head.stdout, checkpointError: updated.stderr || 'git update-ref failed' }
  const others = await runGit(projectPath, ['ls-files', '--others', '--exclude-standard', '-z'])
  const list = others.ok ? others.stdout.split('\0').filter(Boolean) : []
  const truncated = list.length > MAX_UNTRACKED_LIST
  return {
    checkpointRef: ref,
    baselineHead: head.stdout,
    untrackedAtStart: truncated ? list.slice(0, MAX_UNTRACKED_LIST) : list,
    untrackedTruncated: truncated,
  }
}

/** run 记录删除/失效时的孤儿 ref 清理；非 git 目录静默跳过。 */
export async function pruneOrphanCheckpoints(projectPath: string, isLiveRun: (runId: string) => boolean): Promise<number> {
  const listed = await runGit(projectPath, ['for-each-ref', '--format=%(refname)', 'refs/local-agent/checkpoints/'])
  if (!listed.ok || !listed.stdout) return 0
  let pruned = 0
  for (const line of listed.stdout.split(/\r?\n/)) {
    const runId = line.trim().split('/').pop()
    if (!runId || isLiveRun(runId)) continue
    const deleted = await runGit(projectPath, ['update-ref', '-d', line.trim()])
    if (deleted.ok) pruned += 1
  }
  return pruned
}

function withinRoot(root: string, relative: string): string | null {
  const resolved = path.resolve(root, relative)
  const normalizedRoot = path.resolve(root)
  if (resolved === normalizedRoot || resolved.startsWith(normalizedRoot + path.sep)) return resolved
  return null
}

/**
 * 恢复预览：候选文件 = 与快照 ref 有差异的工作区文件 + 运行期间新增的未跟踪文件。
 * userModifiedAfterRun 只对 undo journal 覆盖到的文件可判定（当前 sha vs run 结束时 sha）。
 */
export async function previewCheckpointRestore(projectPath: string, checkpointRef: string, untrackedAtStart: string[], changes: LocalAgentRunChange[]): Promise<LocalAgentCheckpointPreview> {
  const diff = await runGit(projectPath, ['diff', '--name-only', checkpointRef])
  if (!diff.ok) return { ok: false, error: diff.stderr || 'checkpoint reference is not readable', files: [], newUntracked: [] }
  const others = await runGit(projectPath, ['ls-files', '--others', '--exclude-standard'])
  const startSet = new Set(untrackedAtStart)
  const newUntracked = others.ok
    ? others.stdout
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/\\/g, '/'))
        .filter((line) => line && !startSet.has(line))
    : []
  const changedByRun = new Map(changes.map((change) => [change.path, change]))
  const trackedFiles = diff.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter(Boolean)
    .slice(0, MAX_RESTORE_PATHS)
  const files = [] as LocalAgentCheckpointPreview['files']
  for (const relative of trackedFiles) {
    const change = changedByRun.get(relative)
    let userModifiedAfterRun = false
    if (change) {
      try {
        const current = await readTextState(projectPath, relative)
        userModifiedAfterRun = current !== null && current.sha256 !== change.afterSha
      } catch {
        userModifiedAfterRun = false
      }
    }
    files.push({ path: relative, userModifiedAfterRun })
  }
  return { ok: true, files, newUntracked: newUntracked.slice(0, MAX_RESTORE_PATHS), truncated: trackedFiles.length >= MAX_RESTORE_PATHS || newUntracked.length > MAX_RESTORE_PATHS }
}

export async function restoreCheckpointFiles(projectPath: string, checkpointRef: string, paths: string[], removeUntracked: string[]): Promise<LocalAgentCheckpointRestoreResult> {
  const restored: string[] = []
  const skipped: Array<{ path: string; reason: string }> = []
  const removed: string[] = []

  const tracked = paths.filter((item) => item && !item.startsWith('/') && !/^[a-z]:/i.test(item))
  for (let index = 0; index < tracked.length; index += MAX_RESTORE_PATHS) {
    const batch = tracked.slice(index, index + MAX_RESTORE_PATHS)
    const result = await runGit(projectPath, ['restore', '--source', checkpointRef, '--worktree', '--', ...batch])
    if (result.ok) restored.push(...batch)
    else skipped.push(...batch.map((item) => ({ path: item, reason: result.stderr || 'git restore failed' })))
  }

  for (const relative of removeUntracked) {
    if (!relative || path.isAbsolute(relative) || /^[a-z]:/i.test(relative)) {
      skipped.push({ path: relative, reason: 'invalid path' })
      continue
    }
    const resolved = withinRoot(projectPath, relative)
    if (!resolved) {
      skipped.push({ path: relative, reason: 'path escapes project root' })
      continue
    }
    try {
      const stat = await fs.stat(resolved)
      if (!stat.isFile()) {
        skipped.push({ path: relative, reason: 'not a regular file' })
        continue
      }
      await fs.rm(resolved, { force: true })
      removed.push(relative)
    } catch (error) {
      skipped.push({ path: relative, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  return { ok: skipped.length === 0, restored, removed, skipped }
}
