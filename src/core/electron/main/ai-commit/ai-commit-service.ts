import type { BrowserWindow } from 'electron'
import { spawn, spawnSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { StringDecoder } from 'string_decoder'
import { resolveAppResourcePath } from '../app-resource-path'
import { loadConfig } from '../config'
import { toHostAccessiblePath } from '../host-path'
import { createGitCommandRunner, DEFAULT_GIT_OPERATION_TIMEOUT_MS, formatGitCommand, normalizeGitOperationOutput } from '../git/git-command'
import { IPC } from '../ipc'
import { appendAiCommitTaskOutput, getAiCommitTask, upsertAiCommitTask } from '../ai-commit-registry'
import { translateMain, type MainLocale } from '../mainI18n'
import { resolveWindowsPowerShell } from '../shell/windows-shell'
import { wslBridge } from '../wsl-bridge'
import { AGENT_MODEL_SEEDS, buildAgentCommitLaunchInput, buildAgentCommitPrompt, buildScriptCommitPrompt, buildWslAgentCommitArgs, extractAgentModelsFromCodexCache, extractAgentModelsFromHelp, normalizeAgentKey, parseAgentCommitMessage } from '../../../shared/aiCommit/agentCommit'
import { resolveWslVsCodeTarget } from '../shell/openers'
import type { AiEnvironmentController } from '../ai-environment/environment-controller'
import type { AiCommitAgentModelsResult, AiCommitChannel, AiCommitConfig, AiCommitPromptResult, AiCommitRunOverride, AiCommitTaskSnapshot, AiCommitUndoCloseReason, AiCommitUndoResult, AiCommitUndoState } from '../../../shared/types'

type AiCommitServiceDependencies = {
  getMainWindow: () => BrowserWindow | null
  getDefaultWslDistro: () => string
  aiEnvironmentController: AiEnvironmentController
  getLocale: () => MainLocale
}

const AI_COMMIT_UNDO_WINDOW_MS = 30_000
const AI_COMMIT_UNDO_AUTH_GRACE_MS = 10_000
const AI_COMMIT_RUN_TIMEOUT_MS = 5 * 60_000
const GIT_HASH_RE = /^[0-9a-f]{40}$/i
type AiCommitStopReason = 'cancelled' | 'timeout' | 'quit'

type ActiveAiCommitTask = {
  runId: string
  requestStop: (reason: AiCommitStopReason) => boolean
}

function formatAiCommitDuration(ms: number): string {
  if (ms % 60_000 === 0) {
    const minutes = Math.max(1, Math.round(ms / 60_000))
    return `${minutes} minute${minutes > 1 ? 's' : ''}`
  }
  const seconds = Math.max(1, Math.round(ms / 1000))
  return `${seconds} second${seconds > 1 ? 's' : ''}`
}

function resolveAiCommitRuntimeConfig(input: AiCommitConfig | undefined): AiCommitConfig {
  const raw = input ?? {}
  const profiles = Array.isArray(raw.profiles) ? raw.profiles : []
  const activeProfile = profiles.find((profile) => profile.id === raw.activeProfileId) ?? profiles[0]

  return {
    ...raw,
    apiBaseUrl: activeProfile?.apiBaseUrl?.trim() || raw.apiBaseUrl,
    apiKey: activeProfile?.apiKey?.trim() || raw.apiKey,
    model: activeProfile?.model?.trim() || raw.model,
  }
}

export function createAiCommitService(deps: AiCommitServiceDependencies) {
  const activeAiCommitProjects = new Set<string>()
  const activeAiCommitTasks = new Map<string, ActiveAiCommitTask>()
  const gitCommandRunner = createGitCommandRunner({
    getDefaultWslDistro: () => deps.getDefaultWslDistro(),
  })

  function clearActiveAiCommitTask(projectId: string, runId?: string): void {
    const current = activeAiCommitTasks.get(projectId)
    if (!current) return
    if (runId && current.runId !== runId) return
    activeAiCommitTasks.delete(projectId)
  }

  function stopChildProcessTree(proc: ReturnType<typeof spawn>): void {
    const pid = proc.pid

    try {
      if (process.platform === 'win32' && pid != null) {
        const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
          stdio: 'ignore',
          shell: false,
          windowsHide: true,
        })
        killer.on('error', () => {
          try {
            proc.kill('SIGTERM')
          } catch {
            /* already dead */
          }
        })
        return
      }

      if (pid != null) {
        try {
          process.kill(-pid, 'SIGTERM')
        } catch {
          /* already dead */
        }
        setTimeout(() => {
          try {
            process.kill(-pid, 'SIGKILL')
          } catch {
            /* already dead */
          }
        }, 2_000)
        return
      }
    } catch {
      // Fall through to the direct child kill below.
    }

    try {
      proc.kill('SIGTERM')
    } catch {
      /* already dead */
    }
  }

  function sendAiCommitOutput(projectId: string, data: string): void {
    appendAiCommitTaskOutput(projectId, data)
    deps.getMainWindow()?.webContents.send(IPC.AI_COMMIT_OUTPUT, { projectId, data })
  }

  function sendAiCommitStatus(projectId: string, status: 'running' | 'success' | 'error'): void {
    const current = getAiCommitTask(projectId)
    if (current) {
      const now = Date.now()
      upsertAiCommitTask({
        ...current,
        status,
        updatedAt: now,
        finishedAt: status === 'running' ? undefined : now,
      })
    }
    deps.getMainWindow()?.webContents.send(IPC.AI_COMMIT_STATUS, { projectId, status })
  }

  function markAiCommitInterruptedIfOrphan(projectId: string): AiCommitTaskSnapshot | undefined {
    const task = getAiCommitTask(projectId)
    if (!task) return undefined
    if (task.status !== 'running') return task
    if (activeAiCommitProjects.has(projectId)) return task

    const now = Date.now()
    const interruptedLine = '[AI Commit] previous task interrupted: app process exited before completion.\r\n'
    const next = upsertAiCommitTask({
      ...task,
      status: 'error',
      output: `${task.output || ''}${interruptedLine}`,
      updatedAt: now,
      finishedAt: now,
    })

    deps.getMainWindow()?.webContents.send(IPC.AI_COMMIT_OUTPUT, { projectId, data: interruptedLine })
    deps.getMainWindow()?.webContents.send(IPC.AI_COMMIT_STATUS, { projectId, status: 'error' as const })
    return next
  }

  async function readGitHead(repoRoot: string): Promise<string | undefined> {
    const result = await gitCommandRunner.runGitCommand(repoRoot, ['rev-parse', '--verify', 'HEAD'])
    if (result.code !== 0) return undefined
    const head = result.stdout.replace(/\r/g, '').trim()
    return GIT_HASH_RE.test(head) ? head : undefined
  }

  async function readGitRepositoryRoot(repoRoot: string): Promise<string | undefined> {
    const result = await gitCommandRunner.runGitCommand(repoRoot, ['rev-parse', '--show-toplevel'])
    if (result.code !== 0) return undefined
    const repositoryRoot = result.stdout.replace(/\r/g, '').trim()
    return repositoryRoot || undefined
  }

  async function countUndoCommits(repoRoot: string, beforeHead: string | undefined, afterHead: string): Promise<number> {
    const revisionRange = beforeHead ? `${beforeHead}..${afterHead}` : afterHead
    const result = await gitCommandRunner.runGitCommand(repoRoot, ['rev-list', '--count', revisionRange])
    if (result.code !== 0) return 0
    const count = Number.parseInt(result.stdout.replace(/\r/g, '').trim(), 10)
    return Number.isFinite(count) ? Math.max(0, count) : 0
  }

  async function createUndoState(repoRoot: string, runId: string, beforeHead: string | undefined): Promise<AiCommitUndoState | undefined> {
    const afterHead = await readGitHead(repoRoot)
    if (!afterHead || afterHead === beforeHead) return undefined

    const commitCount = await countUndoCommits(repoRoot, beforeHead, afterHead)
    if (commitCount <= 0) return undefined

    const now = Date.now()
    return {
      repoRoot,
      runId,
      beforeHead,
      afterHead,
      commitCount,
      status: 'available',
      createdAt: now,
      expiresAt: now + AI_COMMIT_UNDO_WINDOW_MS,
    }
  }

  function undoStatusForCloseReason(reason: AiCommitUndoCloseReason): AiCommitUndoState['status'] {
    if (reason === 'expired') return 'expired'
    if (reason === 'undone') return 'undone'
    return 'closed'
  }

  function getUndoEffectiveExpiresAt(undo: AiCommitUndoState): number {
    if (Number.isFinite(undo.authStartedAt) && Number.isFinite(undo.authExpiresAt) && (undo.authStartedAt as number) <= undo.expiresAt && (undo.authExpiresAt as number) > undo.expiresAt) {
      return undo.authExpiresAt as number
    }
    return undo.expiresAt
  }

  function closeAiCommitUndo(projectId: string, reason: AiCommitUndoCloseReason = 'manual'): AiCommitTaskSnapshot | null {
    const task = getAiCommitTask(projectId)
    if (!task) return null
    if (!task.undo || task.undo.status !== 'available') return task

    const now = Date.now()
    return upsertAiCommitTask({
      ...task,
      undo: {
        ...task.undo,
        status: undoStatusForCloseReason(reason),
        authStartedAt: undefined,
        authExpiresAt: undefined,
        closedAt: now,
        closeReason: reason,
      },
      undoSuppressedAt: now,
      undoSuppressedReason: reason,
      updatedAt: now,
    })
  }

  function expireAiCommitUndoIfNeeded(task: AiCommitTaskSnapshot | undefined): AiCommitTaskSnapshot | undefined {
    if (!task?.undo || task.undo.status !== 'available') return task
    if (getUndoEffectiveExpiresAt(task.undo) > Date.now()) return task
    return closeAiCommitUndo(task.projectId, 'expired') ?? task
  }

  function beginAiCommitUndoAuth(projectId: string): AiCommitTaskSnapshot | null {
    const task = expireAiCommitUndoIfNeeded(getAiCommitTask(projectId))
    if (!task?.undo || task.undo.status !== 'available') return task ?? null

    const now = Date.now()
    const effectiveExpiresAt = getUndoEffectiveExpiresAt(task.undo)
    if (Number.isFinite(task.undo.authStartedAt) && Number.isFinite(task.undo.authExpiresAt) && effectiveExpiresAt > now) {
      return task
    }

    if (task.undo.expiresAt <= now) {
      return closeAiCommitUndo(projectId, 'expired') ?? task
    }

    return upsertAiCommitTask({
      ...task,
      undo: {
        ...task.undo,
        authStartedAt: now,
        authExpiresAt: task.undo.expiresAt + AI_COMMIT_UNDO_AUTH_GRACE_MS,
      },
      updatedAt: now,
    })
  }

  function cancelAiCommitUndoAuth(projectId: string): AiCommitTaskSnapshot | null {
    const task = getAiCommitTask(projectId)
    if (!task?.undo || task.undo.status !== 'available') return task ?? null

    const now = Date.now()
    if (task.undo.expiresAt <= now) {
      return closeAiCommitUndo(projectId, 'expired') ?? task
    }

    if (!Number.isFinite(task.undo.authStartedAt) && !Number.isFinite(task.undo.authExpiresAt)) {
      return task
    }

    return upsertAiCommitTask({
      ...task,
      undo: {
        ...task.undo,
        authStartedAt: undefined,
        authExpiresAt: undefined,
      },
      updatedAt: now,
    })
  }

  /** 统一的任务子进程执行：输出流转发 + 超时/取消 + 退出码；agent 通道复用。 */
  function spawnTrackedTask(projectId: string, runId: string, command: string, args: string[], cwd: string, opts: { shell?: boolean; stdinText?: string; timeoutMs?: number }): Promise<number | null> {
    return new Promise((resolve) => {
      const startedAt = Date.now()
      let settled = false
      let stopReason: AiCommitStopReason | null = null
      let timeoutHandle: NodeJS.Timeout | null = null
      const stdoutDecoder = new StringDecoder('utf8')
      const stderrDecoder = new StringDecoder('utf8')

      const emit = (text: string) => sendAiCommitOutput(projectId, text.replace(/\r?\n/g, '\r\n'))
      const flushTails = () => {
        const tailOut = stdoutDecoder.end()
        if (tailOut) emit(tailOut)
        const tailErr = stderrDecoder.end()
        if (tailErr) emit(tailErr)
      }
      const clearTimeoutHandle = () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle)
          timeoutHandle = null
        }
      }
      const cleanup = () => {
        clearTimeoutHandle()
        activeAiCommitProjects.delete(projectId)
        clearActiveAiCommitTask(projectId, runId)
      }
      const finalize = (code: number | null) => {
        if (settled) return
        settled = true
        flushTails()
        if (stopReason === 'cancelled') emit('[AI Commit] cancelled by user.\r\n')
        else if (stopReason === 'timeout') emit(`[AI Commit] agent timed out after ${formatAiCommitDuration(Math.max(1, Date.now() - startedAt))} and was stopped.\r\n`)
        else if (stopReason === 'quit') emit('[AI Commit] stopped because the app is quitting.\r\n')
        cleanup()
        resolve(code)
      }

      let child: ReturnType<typeof spawn>
      try {
        child = spawn(command, args, { cwd, shell: opts.shell ?? false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      } catch (error) {
        emit(`[AI Commit] process error: ${error instanceof Error ? error.message : String(error)}\r\n`)
        cleanup()
        resolve(null)
        return
      }

      const stdin = child.stdin
      if (stdin) {
        stdin.on('error', () => {
          /* EPIPE on short-lived CLIs is benign */
        })
        if (opts.stdinText != null) stdin.write(opts.stdinText)
        stdin.end()
      }

      child.stdout?.on('data', (buf: Buffer) => {
        const text = stdoutDecoder.write(buf)
        if (text) emit(text)
      })
      child.stderr?.on('data', (buf: Buffer) => {
        const text = stderrDecoder.write(buf)
        if (text) emit(text)
      })
      child.on('error', (err) => {
        emit(`[AI Commit] process error: ${err.message}\r\n`)
        finalize(null)
      })
      child.on('close', (code) => finalize(code))

      const requestStop = (reason: AiCommitStopReason): boolean => {
        if (settled) return false
        if (stopReason) return true
        stopReason = reason
        if (reason === 'cancelled') emit('[AI Commit] cancel requested. Stopping current task...\r\n')
        else if (reason === 'timeout') emit('[AI Commit] agent run timed out. Stopping current task...\r\n')
        else if (reason === 'quit') emit('[AI Commit] app is quitting. Stopping current task...\r\n')
        stopChildProcessTree(child)
        return true
      }
      activeAiCommitTasks.set(projectId, { runId, requestStop })
      timeoutHandle = setTimeout(() => requestStop('timeout'), opts.timeoutMs ?? AI_COMMIT_RUN_TIMEOUT_MS)

      if (stopReason) requestStop(stopReason)
    })
  }

  type AgentCommitEnvironment = { kind: 'wsl'; distro: string; linuxPath: string } | { kind: 'host' } | { kind: 'posix' }

  /** 与 git runner 同一判定：WSL 仓库的 agent 在 distro 内跑，其余在宿主/POSIX 本机跑。 */
  function resolveAgentEnvironment(repoRoot: string): AgentCommitEnvironment {
    if (process.platform === 'win32') {
      const distro = deps.getDefaultWslDistro() || 'Ubuntu'
      const target = resolveWslVsCodeTarget(repoRoot, distro)
      if (target) return { kind: 'wsl', distro: target.distro, linuxPath: target.linuxPath }
      return { kind: 'host' }
    }
    return { kind: 'posix' }
  }

  /** Windows 上 shell:false 无法直接起 .cmd shim，先按 PATHEXT 解析绝对路径。 */
  function resolveHostExecutable(command: string): string {
    if (process.platform !== 'win32') return command
    if (command.includes('\\') || command.includes('/')) return command
    for (const suffix of ['', '.cmd', '.exe', '.bat']) {
      const candidate = command + suffix
      if (existsSync(candidate)) return candidate
    }
    try {
      const probe = spawnSync('where.exe', [command], { encoding: 'utf8', windowsHide: true })
      if (probe.status === 0) {
        const lines = probe.stdout
          .replace(/\r/g, '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
        // npm 垫片同一目录下既有无扩展名的 Unix 壳脚本也有 .cmd：CreateProcess 只能跑后者。
        const preferred = lines.find((line) => /\.(exe|cmd|bat)$/i.test(line))
        return preferred ?? lines[0] ?? command
      }
    } catch {
      /* fall through */
    }
    return command
  }

  /** .cmd/.bat 垫片必须经 cmd.exe 启动：Node shell:false 直接 spawn 会 EINVAL。 */
  function resolveWindowsSpawn(command: string, args: string[]): { command: string; args: string[]; shell: boolean } {
    if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) return { command, args, shell: false }
    const quote = (value: string) => (/\s/.test(value) ? `"${value}"` : value)
    return { command: [quote(command), ...args.map(quote)].join(' '), args: [], shell: true }
  }

  function formatCommitMessageText(title: string, bullets: string[]): string {
    return [title, ...bullets].filter((line) => line.trim()).join('\n')
  }

  /** 本地 Agent 通道：暂存归我们，AI 生成走终端 CLI agent（只产文本），提交与 undo 链路也归我们。 */
  async function runAgentCommit(projectId: string, repositoryRoot: string, aiCfg: AiCommitConfig): Promise<boolean> {
    const now = Date.now()
    const runId = `${now}-${Math.random().toString(36).slice(2, 8)}`
    const beforeHead = await readGitHead(repositoryRoot)
    upsertAiCommitTask({ projectId, repoRoot: repositoryRoot, runId, status: 'running', output: '', startedAt: now, updatedAt: now, override: undefined })
    activeAiCommitProjects.add(projectId)
    sendAiCommitStatus(projectId, 'running')

    const emit = (line: string) => sendAiCommitOutput(projectId, `[auto-commit] ${line}\r\n`)
    const failAgent = (reason: string) => {
      sendAiCommitOutput(projectId, `[AI Commit] process error: ${reason}\r\n`)
      sendAiCommitStatus(projectId, 'error')
      activeAiCommitProjects.delete(projectId)
      clearActiveAiCommitTask(projectId, runId)
      return false
    }

    const agent = (aiCfg.agent || '').trim()
    if (!agent) return failAgent('local agent is not configured (Settings -> AI Commit -> generation channel)')

    const maxBullets = Math.max(1, Math.min(20, Number.isFinite(aiCfg.maxBullets) ? Math.trunc(aiCfg.maxBullets as number) : 8))
    sendAiCommitOutput(projectId, `\r\n[AI Commit] Starting in ${repositoryRoot}\r\n`)
    sendAiCommitOutput(projectId, `[AI Commit] channel: agent (${agent})\r\n`)

    await gitCommandRunner.runGitCommand(repositoryRoot, ['add', '-A'])
    emit('stage: AI message generation')
    const branchResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const statResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['diff', '--cached', '--stat'])
    const nameResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['diff', '--cached', '--name-only'])
    const files = nameResult.stdout
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    if (files.length === 0) {
      emit('[auto-commit] no staged changes, nothing to commit')
      return failAgent('no staged changes to commit')
    }

    const env = resolveAgentEnvironment(repositoryRoot)
    const prompt = buildAgentCommitPrompt({
      repoRoot: repositoryRoot,
      branch: branchResult.code === 0 ? branchResult.stdout.trim() : undefined,
      statText: statResult.code === 0 ? statResult.stdout : '',
      files,
      maxBullets,
      language: deps.getLocale() === 'zh-CN' ? 'zh-CN' : 'en',
    })
    const launch = buildAgentCommitLaunchInput(agent, prompt, aiCfg.agentModel)

    emit('stage: calling local agent in terminal')
    let exitCode: number | null
    if (env.kind === 'wsl') {
      sendAiCommitOutput(projectId, `[AI Commit] shell: wsl:${env.distro}\r\n`)
      exitCode = await spawnTrackedTask(projectId, runId, 'wsl.exe', buildWslAgentCommitArgs(env.distro, env.linuxPath, launch.command, launch.args), repositoryRoot, { stdinText: launch.stdin })
    } else if (env.kind === 'host') {
      sendAiCommitOutput(projectId, `[AI Commit] shell: ${launch.command}\r\n`)
      const spawnTarget = resolveWindowsSpawn(resolveHostExecutable(launch.command), launch.args)
      exitCode = await spawnTrackedTask(projectId, runId, spawnTarget.command, spawnTarget.args, repositoryRoot, { shell: spawnTarget.shell, stdinText: launch.stdin })
    } else {
      sendAiCommitOutput(projectId, `[AI Commit] shell: ${launch.command}\r\n`)
      exitCode = await spawnTrackedTask(projectId, runId, launch.command, launch.args, repositoryRoot, { stdinText: launch.stdin })
    }

    if (exitCode === null) {
      return failAgent(`agent ${agent} exited abnormally`)
    }

    return finishAgentCommit(projectId, runId, repositoryRoot, beforeHead, exitCode)
  }

  async function finishAgentCommit(projectId: string, runId: string, repositoryRoot: string, beforeHead: string | undefined, exitCode: number): Promise<boolean> {
    const emit = (line: string) => sendAiCommitOutput(projectId, `[auto-commit] ${line}\r\n`)
    const task = getAiCommitTask(projectId)
    const rawOutput = task?.output ?? ''

    const candidate = parseAgentCommitMessage(rawOutput)
    if (!candidate) {
      emit('agent output has no parsable commit message')
      sendAiCommitStatus(projectId, 'error')
      activeAiCommitProjects.delete(projectId)
      clearActiveAiCommitTask(projectId, runId)
      return false
    }

    const message = formatCommitMessageText(candidate.title, candidate.bullets)
    sendAiCommitOutput(projectId, `\r\n[auto-commit] Commit message:\r\n`)
    sendAiCommitOutput(projectId, `  ${candidate.title}\r\n`)
    for (const bullet of candidate.bullets) {
      sendAiCommitOutput(projectId, `  ${bullet}\r\n`)
    }

    if (exitCode !== 0) {
      emit(`agent exited with code ${exitCode}, commit still attempted with parsed message`)
    }

    emit('stage: git commit')
    const commit = await runAgentGitCommit(repositoryRoot, message)
    if (commit.code !== 0) {
      const output = normalizeGitOperationOutput(commit.stdout, commit.stderr, {})
      sendAiCommitOutput(projectId, `${output.replace(/\r?\n/g, '\r\n')}\r\n`)
      emit('[auto-commit] git commit failed')
      sendAiCommitStatus(projectId, 'error')
      activeAiCommitProjects.delete(projectId)
      clearActiveAiCommitTask(projectId, runId)
      return false
    }

    emit('[auto-commit] Done.')
    sendAiCommitOutput(projectId, '[AI Commit] finished with code 0\r\n')
    try {
      const undo = await createUndoState(repositoryRoot, runId, beforeHead)
      const current = getAiCommitTask(projectId)
      if (undo && current?.runId === runId) {
        upsertAiCommitTask({ ...current, undo, updatedAt: Date.now() })
        sendAiCommitOutput(projectId, `[AI Commit] undo available for ${undo.commitCount} commit${undo.commitCount > 1 ? 's' : ''} (30s, +10s while confirming).\r\n`)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      sendAiCommitOutput(projectId, `[AI Commit] undo inspection failed: ${message}\r\n`)
    }
    sendAiCommitStatus(projectId, 'success')
    activeAiCommitProjects.delete(projectId)
    clearActiveAiCommitTask(projectId, runId)
    return true
  }

  /** agent 通道的 git commit：提交信息经 stdin 传入，WSL 仓库在 distro 内执行。 */
  function runAgentGitCommit(repoRoot: string, message: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const env = resolveAgentEnvironment(repoRoot)
      const b64 = Buffer.from(message, 'utf8').toString('base64')
      let command = 'git'
      let args = ['commit', '-F', '-']
      let cwd = repoRoot
      if (env.kind === 'wsl') {
        command = 'wsl.exe'
        args = ['-d', env.distro, '--', 'sh', '-c', `cd '${env.linuxPath.replace(/'/g, `'\\''`)}' && printf '%s' '${b64}' | base64 -d | git commit -F -`]
        cwd = process.cwd()
      } else if (process.platform === 'win32') {
        command = 'git'
      }
      try {
        const child = spawn(command, args, { cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
        const out: Buffer[] = []
        const err: Buffer[] = []
        child.stdout?.on('data', (buf: Buffer) => out.push(buf))
        child.stderr?.on('data', (buf: Buffer) => err.push(buf))
        child.stdin.on('error', () => {
          /* EPIPE is reported via close code */
        })
        if (env.kind === 'wsl') child.stdin.end()
        else {
          child.stdin.write(message)
          child.stdin.end()
        }
        child.on('error', (error) => resolve({ code: null, stdout: '', stderr: error.message }))
        child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }))
      } catch (error) {
        resolve({ code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
      }
    })
  }

  function captureCommandOutput(command: string, args: string[], cwd: string, mergeStderr: boolean, timeoutMs: number): Promise<{ code: number | null; text: string }> {
    return new Promise((resolve) => {
      try {
        const target = resolveWindowsSpawn(command, args)
        const child = spawn(target.command, target.args, { cwd, shell: target.shell, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
        const chunks: Buffer[] = []
        const timer = setTimeout(() => stopChildProcessTree(child), timeoutMs)
        child.stdout?.on('data', (buf: Buffer) => chunks.push(buf))
        if (mergeStderr) child.stderr?.on('data', (buf: Buffer) => chunks.push(buf))
        child.on('error', (error) => {
          clearTimeout(timer)
          resolve({ code: null, text: error.message })
        })
        child.on('close', (code) => {
          clearTimeout(timer)
          resolve({ code, text: Buffer.concat(chunks).toString('utf8') })
        })
      } catch (error) {
        resolve({ code: null, text: error instanceof Error ? error.message : String(error) })
      }
    })
  }

  /** 获取 agent 可用模型列表：help 解析 + 本地缓存，拿不到时回退内置别名种子。 */
  async function getAiCommitAgentModels(request: { repoRoot?: string; agent: string }): Promise<AiCommitAgentModelsResult> {
    const agent = (request?.agent || '').trim()
    if (!agent) return { agent, ok: false, models: [], source: 'none', error: 'agent is required' }
    const key = normalizeAgentKey(agent)
    const repoRoot = (request.repoRoot || '').trim()
    const cwd = repoRoot || process.cwd()
    const env = repoRoot ? resolveAgentEnvironment(repoRoot) : { kind: process.platform === 'win32' ? ('host' as const) : ('posix' as const) }
    const models: string[] = []
    let source: AiCommitAgentModelsResult['source'] = 'none'

    const collect = (items: string[]) => {
      for (const item of items) {
        if (!models.includes(item)) models.push(item)
      }
    }

    try {
      let helpText = ''
      if (env.kind === 'wsl') {
        const result = await captureCommandOutput('wsl.exe', ['-d', env.distro, '--', 'sh', '-c', `command -v ${key} >/dev/null 2>&1 || exit 127; ${key} --help 2>&1 | head -c 262144`], cwd, false, 20_000)
        helpText = result.text
      } else {
        const result = await captureCommandOutput(process.platform === 'win32' ? resolveHostExecutable(key) : key, ['--help'], cwd, true, 20_000)
        helpText = result.text
      }
      const helpModels = extractAgentModelsFromHelp(helpText)
      if (helpModels.length > 0) {
        source = 'help'
        collect(helpModels)
      }
    } catch {
      /* help 不可用时静默回退 */
    }

    if (key === 'codex') {
      try {
        const home = process.env.HOME || process.env.USERPROFILE || ''
        const cachePath = join(home, '.codex', 'models_cache.json')
        if (home && existsSync(cachePath)) {
          const cached = extractAgentModelsFromCodexCache(readFileSync(cachePath, 'utf8'))
          if (cached.length > 0) {
            if (source === 'none') source = 'cache'
            collect(cached)
          }
        }
      } catch {
        /* cache is best-effort */
      }
    }

    if (models.length === 0) {
      const seeds = AGENT_MODEL_SEEDS[key] ?? []
      if (seeds.length > 0) {
        source = 'help'
        collect([...seeds])
      }
    }

    return { agent: key, ok: models.length > 0, models, source: models.length > 0 ? source : 'none' }
  }

  /** 组装本次通道真正会喂给模型/agent 的提示词预览：失败时可复制到网页版模型手动产出提交信息。 */
  async function getAiCommitPrompt(request: { repoRoot: string; override?: AiCommitRunOverride }): Promise<AiCommitPromptResult> {
    const repositoryRoot = await readGitRepositoryRoot((request?.repoRoot || '').trim())
    if (!repositoryRoot) return { ok: false, channel: 'script', prompt: '', error: 'not a git repository' }

    const aiCfgRaw = resolveAiCommitRuntimeConfig(loadConfig().aiCommit)
    const aiCfg: AiCommitConfig = {
      ...aiCfgRaw,
      maxBullets: typeof request?.override?.maxBullets === 'number' ? request.override.maxBullets : aiCfgRaw.maxBullets,
      channel: request?.override?.channel ?? aiCfgRaw.channel,
      agent: request?.override?.agent ?? aiCfgRaw.agent,
      agentModel: typeof request?.override?.agentModel === 'string' ? request.override.agentModel : aiCfgRaw.agentModel,
    }
    const channel: AiCommitChannel = aiCfg.channel === 'agent' ? 'agent' : 'script'
    const maxBullets = Math.max(1, Math.min(20, Number.isFinite(aiCfg.maxBullets) ? Math.trunc(aiCfg.maxBullets as number) : 8))

    const statResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['diff', '--cached', '--stat'])
    const nameResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['diff', '--cached', '--name-only'])
    const files = nameResult.stdout
      .replace(/\r/g, '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    if (channel === 'agent') {
      const agent = (aiCfg.agent || '').trim()
      if (!agent) return { ok: false, channel, prompt: '', error: 'local agent is not configured (Settings -> AI Commit -> generation channel)' }
      const branchResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
      return {
        ok: true,
        channel,
        prompt: buildAgentCommitPrompt({
          repoRoot: repositoryRoot,
          branch: branchResult.code === 0 ? branchResult.stdout.trim() : undefined,
          statText: statResult.code === 0 ? statResult.stdout : '',
          files,
          maxBullets,
          language: deps.getLocale() === 'zh-CN' ? 'zh-CN' : 'en',
        }),
      }
    }

    const patchResult = await gitCommandRunner.runGitCommand(repositoryRoot, ['diff', '--cached', '--unified=0'])
    const patchText = patchResult.code === 0 ? patchResult.stdout.slice(0, 12_000) : ''
    return { ok: true, channel, prompt: buildScriptCommitPrompt({ filesText: files.join('\n'), statText: statResult.code === 0 ? statResult.stdout : '', patchText, maxBullets }) }
  }

  async function runAiCommit(projectId: string, repoRoot: string, override?: AiCommitRunOverride): Promise<boolean> {
    const existing = markAiCommitInterruptedIfOrphan(projectId)
    if (existing && existing.status === 'running') {
      sendAiCommitOutput(projectId, '[AI Commit] skipped: a commit task is already running for this project.\r\n')
      sendAiCommitStatus(projectId, 'running')
      return true
    }

    const repositoryRoot = await readGitRepositoryRoot(repoRoot)
    if (!repositoryRoot) {
      const message = translateMain(deps.getLocale(), 'git.notARepository')
      sendAiCommitOutput(projectId, `[AI Commit] process error: ${message}\r\n`)
      sendAiCommitStatus(projectId, 'error')
      return false
    }

    const config = loadConfig()
    const aiCfgRaw = resolveAiCommitRuntimeConfig(config.aiCommit)
    const aiCfg = {
      ...aiCfgRaw,
      split: typeof override?.split === 'boolean' ? override.split : aiCfgRaw.split,
      splitMaxBatches: typeof override?.splitMaxBatches === 'number' ? override.splitMaxBatches : aiCfgRaw.splitMaxBatches,
      maxBullets: typeof override?.maxBullets === 'number' ? override.maxBullets : aiCfgRaw.maxBullets,
      channel: override?.channel ?? aiCfgRaw.channel,
      agent: override?.agent ?? aiCfgRaw.agent,
      agentModel: typeof override?.agentModel === 'string' ? override.agentModel : aiCfgRaw.agentModel,
    }

    if (aiCfg.channel === 'agent') {
      return runAgentCommit(projectId, repositoryRoot, aiCfg)
    }

    const now = Date.now()
    const runId = `${now}-${Math.random().toString(36).slice(2, 8)}`
    const beforeHead = await readGitHead(repositoryRoot)
    upsertAiCommitTask({
      projectId,
      repoRoot: repositoryRoot,
      runId,
      status: 'running',
      output: '',
      startedAt: now,
      updatedAt: now,
      override,
    })
    activeAiCommitProjects.add(projectId)

    const wslPwshPath = (aiCfg.wslPwshPath || '').replace(/[\r\n]/g, '').trim() || '/snap/bin/pwsh'
    const splitEnabled = Boolean(aiCfg.split)
    const splitMaxBatches = Math.max(1, Math.min(12, Number.isFinite(aiCfg.splitMaxBatches) ? Math.trunc(aiCfg.splitMaxBatches as number) : 4))
    const maxBullets = Math.max(1, Math.min(20, Number.isFinite(aiCfg.maxBullets) ? Math.trunc(aiCfg.maxBullets as number) : 8))
    const scriptPs1Path = resolveAppResourcePath('script', 'auto-git-commit', 'auto_commit.ps1')
    const scriptPs1WslPath = process.platform === 'win32' ? wslBridge.toWslPath(scriptPs1Path) : null
    const hostRepoRoot = process.platform === 'win32' ? toHostAccessiblePath(repositoryRoot, deps.getDefaultWslDistro()) : repositoryRoot

    sendAiCommitStatus(projectId, 'running')
    sendAiCommitOutput(projectId, `\r\n[AI Commit] Starting in ${repositoryRoot}\r\n`)
    sendAiCommitOutput(projectId, `[AI Commit] mode: ${splitEnabled ? `split (max batches=${splitMaxBatches})` : 'single'}, max bullets=${maxBullets}\r\n`)

    return new Promise<boolean>((resolve) => {
      let launchPlanPromise = deps.aiEnvironmentController.resolveAiCommitLaunch({
        repoRoot: repositoryRoot,
        scriptPath: scriptPs1Path,
        scriptWslPath: scriptPs1WslPath,
        aiCommitConfig: {
          ...aiCfg,
          enabled: aiCfg.enabled ?? true,
          apiBaseUrl: aiCfg.apiBaseUrl?.trim(),
          apiKey: aiCfg.apiKey?.trim(),
          model: aiCfg.model?.trim(),
          wslPwshPath,
          split: splitEnabled,
          splitMaxBatches,
          maxBullets,
        },
      })
      let child = null as ReturnType<typeof spawn> | null

      let started = false
      let settled = false
      let stopReason: AiCommitStopReason | null = null
      const allowWindowsFallback = process.platform === 'win32'
      let switchedToWindowsPowerShell = false
      let timeoutHandle: NodeJS.Timeout | null = null

      const stdoutDecoder = new StringDecoder('utf8')
      const stderrDecoder = new StringDecoder('utf8')

      const clearTimeoutHandle = () => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle)
          timeoutHandle = null
        }
      }

      const cleanup = () => {
        clearTimeoutHandle()
        activeAiCommitProjects.delete(projectId)
        clearActiveAiCommitTask(projectId, runId)
      }

      const flushTails = () => {
        const tailOut = stdoutDecoder.end()
        if (tailOut) {
          sendAiCommitOutput(projectId, tailOut.replace(/\r?\n/g, '\r\n'))
        }
        const tailErr = stderrDecoder.end()
        if (tailErr) {
          sendAiCommitOutput(projectId, tailErr.replace(/\r?\n/g, '\r\n'))
        }
      }

      const finishStoppedTask = () => {
        if (stopReason === 'cancelled') {
          sendAiCommitOutput(projectId, '[AI Commit] cancelled by user.\r\n')
        } else if (stopReason === 'timeout') {
          sendAiCommitOutput(projectId, `[AI Commit] timed out after ${formatAiCommitDuration(AI_COMMIT_RUN_TIMEOUT_MS)} and was stopped.\r\n`)
        } else if (stopReason === 'quit') {
          sendAiCommitOutput(projectId, '[AI Commit] stopped because the app is quitting.\r\n')
        }
        sendAiCommitStatus(projectId, 'error')
        cleanup()
        resolve(false)
      }

      const finalize = (code: number | null) => {
        if (settled) return
        settled = true
        void (async () => {
          flushTails()
          if (stopReason) {
            finishStoppedTask()
            return
          }
          const ok = code === 0
          sendAiCommitOutput(projectId, `[AI Commit] finished with code ${code}\r\n`)

          if (ok) {
            try {
              const undo = await createUndoState(repositoryRoot, runId, beforeHead)
              const current = getAiCommitTask(projectId)
              if (undo && current?.runId === runId) {
                upsertAiCommitTask({
                  ...current,
                  undo,
                  updatedAt: Date.now(),
                })
                sendAiCommitOutput(projectId, `[AI Commit] undo available for ${undo.commitCount} commit${undo.commitCount > 1 ? 's' : ''} (30s, +10s while confirming).\r\n`)
              }
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error)
              sendAiCommitOutput(projectId, `[AI Commit] undo inspection failed: ${message}\r\n`)
            }
          }

          sendAiCommitStatus(projectId, ok ? 'success' : 'error')
          cleanup()
          resolve(ok)
        })()
      }

      const fail = (message: string) => {
        if (settled) return
        settled = true
        clearTimeoutHandle()
        sendAiCommitOutput(projectId, `[AI Commit] process error: ${message}\r\n`)
        sendAiCommitStatus(projectId, 'error')
        cleanup()
        resolve(false)
      }

      const requestStop = (reason: AiCommitStopReason): boolean => {
        if (settled) return false
        if (stopReason) return true

        stopReason = reason
        if (reason === 'cancelled') {
          sendAiCommitOutput(projectId, '[AI Commit] cancel requested. Stopping current task...\r\n')
        } else if (reason === 'timeout') {
          sendAiCommitOutput(projectId, `[AI Commit] timed out after ${formatAiCommitDuration(AI_COMMIT_RUN_TIMEOUT_MS)}. Stopping current task...\r\n`)
        } else if (reason === 'quit') {
          sendAiCommitOutput(projectId, '[AI Commit] app is quitting. Stopping current task...\r\n')
        }

        if (!child) {
          settled = true
          finishStoppedTask()
          return true
        }

        stopChildProcessTree(child)
        return true
      }

      activeAiCommitTasks.set(projectId, {
        runId,
        requestStop,
      })
      timeoutHandle = setTimeout(() => {
        requestStop('timeout')
      }, AI_COMMIT_RUN_TIMEOUT_MS)

      const attachStreams = (proc: ReturnType<typeof spawn>) => {
        proc.stdout?.on('data', (buf: Buffer) => {
          const text = stdoutDecoder.write(buf)
          if (text) {
            sendAiCommitOutput(projectId, text.replace(/\r?\n/g, '\r\n'))
          }
        })

        proc.stderr?.on('data', (buf: Buffer) => {
          const text = stderrDecoder.write(buf)
          if (text) {
            sendAiCommitOutput(projectId, text.replace(/\r?\n/g, '\r\n'))
          }
        })
      }

      void launchPlanPromise
        .then((plan) => {
          if (settled) return
          child = spawn(plan.command, plan.args, {
            cwd: plan.cwd,
            shell: plan.shell ?? false,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: plan.env ? { ...process.env, ...plan.env } : process.env,
          })

          child.on('spawn', () => {
            started = true
            sendAiCommitOutput(projectId, `[AI Commit] shell: ${plan.outputLabel}\r\n`)
            attachStreams(child!)
          })

          child.on('error', (err) => {
            if (stopReason) {
              finalize(null)
              return
            }
            if (!started && allowWindowsFallback && !switchedToWindowsPowerShell) {
              switchedToWindowsPowerShell = true
              const fallbackShell = resolveWindowsPowerShell('powershell')
              sendAiCommitOutput(projectId, `[AI Commit] shell launch failed, fallback to ${fallbackShell.command} (${err.message})\r\n`)
              child = spawn(
                fallbackShell.command,
                [
                  '-NoProfile',
                  '-ExecutionPolicy',
                  'Bypass',
                  '-File',
                  scriptPs1Path,
                  '-All',
                  ...((aiCfg.enabled ?? true) ? ['-UseAi'] : []),
                  ...(splitEnabled ? ['-Split', '-SplitMaxBatches', String(splitMaxBatches)] : []),
                  '-MaxBullets',
                  String(maxBullets),
                  ...(aiCfg.apiBaseUrl && aiCfg.apiBaseUrl.trim() ? ['-ApiBaseUrl', aiCfg.apiBaseUrl.trim()] : []),
                  ...(aiCfg.apiKey && aiCfg.apiKey.trim() ? ['-ApiKey', aiCfg.apiKey.trim()] : []),
                  ...(aiCfg.model && aiCfg.model.trim() ? ['-Model', aiCfg.model.trim()] : []),
                ],
                {
                  cwd: hostRepoRoot,
                  shell: false,
                  stdio: ['ignore', 'pipe', 'pipe'],
                },
              )
              child.on('spawn', () => {
                sendAiCommitOutput(projectId, `[AI Commit] shell: ${fallbackShell.kind}\r\n`)
                attachStreams(child!)
              })
              child.on('error', (fallbackErr) => {
                if (stopReason) {
                  finalize(null)
                  return
                }
                fail(fallbackErr.message)
              })
              child.on('close', (code) => finalize(code))
              if (stopReason) {
                requestStop(stopReason)
              }
              return
            }

            fail(err.message)
          })

          child.on('close', (code) => {
            finalize(code)
          })

          if (stopReason) {
            requestStop(stopReason)
          }
        })
        .catch((error) => {
          if (settled) return
          fail(error instanceof Error ? error.message : String(error))
        })
    })
  }

  function getAiCommitState(projectId: string): AiCommitTaskSnapshot | null {
    return expireAiCommitUndoIfNeeded(markAiCommitInterruptedIfOrphan(projectId)) ?? null
  }

  function cancelAiCommit(projectId: string): boolean {
    const task = activeAiCommitTasks.get(projectId)
    if (!task) return false
    return task.requestStop('cancelled')
  }

  function cleanupOnBeforeQuit(): void {
    for (const task of activeAiCommitTasks.values()) {
      task.requestStop('quit')
    }
  }

  async function undoAiCommit(projectId: string): Promise<AiCommitUndoResult> {
    const checkedAt = Date.now()
    const task = expireAiCommitUndoIfNeeded(getAiCommitTask(projectId))
    const repoRoot = task?.undo?.repoRoot || task?.repoRoot || ''
    const fail = (message: string, command = '', output = message, exitCode: number | null = null): AiCommitUndoResult => ({
      projectId,
      repoRoot,
      ok: false,
      checkedAt,
      command,
      output,
      exitCode,
      error: message,
      undo: task?.undo,
    })

    if (!task?.undo) {
      return fail('No AI commit undo is available.')
    }

    const undo = task.undo
    if (undo.status !== 'available') {
      return fail('AI commit undo is no longer available.')
    }

    if (getUndoEffectiveExpiresAt(undo) <= Date.now()) {
      const closed = closeAiCommitUndo(projectId, 'expired')
      return {
        ...fail('AI commit undo window expired.'),
        undo: closed?.undo,
      }
    }

    const currentHead = await readGitHead(undo.repoRoot)
    if (currentHead !== undo.afterHead) {
      const closed = closeAiCommitUndo(projectId, 'head-changed')
      const message = 'Current HEAD changed after AI commit; undo was closed.'
      sendAiCommitOutput(projectId, `[AI Commit] undo skipped: ${message}\r\n`)
      return {
        ...fail(message),
        undo: closed?.undo,
      }
    }

    const args = undo.beforeHead ? ['reset', '--soft', undo.beforeHead] : ['update-ref', '-d', 'HEAD']
    const command = formatGitCommand(args)
    sendAiCommitOutput(projectId, `[AI Commit] undo: ${command}\r\n`)

    const execution = await gitCommandRunner.runGitCommand(undo.repoRoot, args, {
      timeoutMs: DEFAULT_GIT_OPERATION_TIMEOUT_MS,
    })
    const output = normalizeGitOperationOutput(execution.stdout, execution.stderr, {
      stdoutLimit: execution.stdoutLimit,
      stderrLimit: execution.stderrLimit,
    })

    if (execution.code !== 0) {
      sendAiCommitOutput(projectId, `[AI Commit] undo failed: ${output}\r\n`)
      return fail(output, command, output, execution.code)
    }

    const closed = closeAiCommitUndo(projectId, 'undone')
    sendAiCommitOutput(projectId, `[AI Commit] undo complete: returned before ${undo.commitCount} commit${undo.commitCount > 1 ? 's' : ''}.\r\n`)

    return {
      projectId,
      repoRoot: undo.repoRoot,
      ok: true,
      checkedAt,
      command,
      output,
      exitCode: execution.code,
      undo: closed?.undo,
    }
  }

  return {
    runAiCommit,
    getAiCommitAgentModels,
    getAiCommitPrompt,
    getAiCommitState,
    cancelAiCommit,
    beginAiCommitUndoAuth,
    cancelAiCommitUndoAuth,
    undoAiCommit,
    closeAiCommitUndo,
    cleanupOnBeforeQuit,
  }
}

export type AiCommitService = ReturnType<typeof createAiCommitService>
