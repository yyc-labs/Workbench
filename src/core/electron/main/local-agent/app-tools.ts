import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nativeImage } from 'electron'
import type { RunTask, RunTaskProgressEvent } from '../../../shared/runTasks'
import type { BrowserAgentService } from '../browser-agent/browser-agent-service'
import type { GitService } from '../git/git-service'
import type { RequirementService } from '../requirement/requirementService'
import type { TranscriptService } from '../transcript/transcriptService'
import { isUserHomePath } from './file-access'
import { imageFormatFromPath, inspectImageHeader, MAX_OUTPUT_IMAGE_DIMENSION, MAX_SOURCE_IMAGE_BYTES, MAX_SOURCE_IMAGE_PIXELS } from './image-format'
import { encodeImageWithinBudget, resizeToFit } from './image-normalize'
import type { LocalAgentAppToolExecutor, LocalAgentAppToolInput, LocalAgentAppToolResult } from './protocol'

const MAX_OUTPUT_CHARS = 12_000
const MAX_TRANSCRIPT_SCAN = 100

export interface RunTaskToolDeps {
  /** Effective tasks for the project (config file, else the legacy single-command fields). */
  listTasks: (projectId: string, projectPath: string) => { tasks: RunTask[]; fromConfig: boolean }
  start: (projectId: string, projectPath: string, task: RunTask) => Promise<boolean>
  stop: (projectId: string, taskId: string) => Promise<boolean>
  getState: (projectId: string) => RunTaskProgressEvent | null
  getTaskOutput: (projectId: string, taskId: string) => string
}

interface AppToolDependencies {
  gitService: GitService
  requirementService: RequirementService
  transcriptService: TranscriptService
  runTasks: RunTaskToolDeps
  browserAgent: BrowserAgentService
  /** 会话命名：由本地 Agent 服务落标题；遇到用户手动命名（titleLocked）必须让路。 */
  threadTitles: {
    applyThreadTitle: (input: { projectId: string; threadId: string; title: string; locked: boolean }) => Promise<{ ok: boolean; reason?: 'empty-title' | 'thread-not-found' | 'user-locked' }>
  }
}

function truncate(text: string): string {
  return text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (${text.length - MAX_OUTPUT_CHARS} more chars)` : text
}

function failure(code: string, message: string): LocalAgentAppToolResult {
  return { ok: false, code, summary: message, error: message }
}

function excerptAround(text: string, query: string): string {
  const index = text.toLowerCase().indexOf(query.toLowerCase())
  if (index < 0) return ''
  const start = Math.max(0, index - 120)
  const end = Math.min(text.length, index + query.length + 160)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`
}

export function createLocalAgentAppToolExecutor(deps: AppToolDependencies): LocalAgentAppToolExecutor {
  async function gitDiff(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const pathArg = typeof input.args.path === 'string' ? input.args.path.trim() : ''
    const snapshot = await deps.gitService.readGitRepositorySnapshot(input.projectPath)
    if (!snapshot.isGitRepository) {
      return failure('NOT_GIT_REPOSITORY', snapshot.error ?? 'The project is not a git repository.')
    }
    const branch = snapshot.branch
    const branchLine = branch.detached ? `Detached HEAD${branch.oid ? ` ${branch.oid}` : ''}` : `Branch ${branch.current}${branch.upstream ? ` → ${branch.upstream}` : ''}${branch.ahead ? ` (ahead ${branch.ahead})` : ''}${branch.behind ? ` (behind ${branch.behind})` : ''}`

    if (pathArg) {
      if (pathArg.startsWith('/') || pathArg.includes('..')) return failure('INVALID_ARGS', 'path must be a project-relative path without "..".')
      // 项目可能是仓库的子目录：git 需要相对仓库根的路径。
      const repoPrefix = path.relative(snapshot.repoRoot, input.projectPath).replace(/\\/g, '/')
      const gitPath = repoPrefix ? `${repoPrefix}/${pathArg}` : pathArg
      const diff = await deps.gitService.getGitFileDiff({ repoRoot: snapshot.repoRoot, filePath: gitPath, staged: false })
      if (!diff.ok) return failure('GIT_DIFF_FAILED', diff.error ?? `Failed to read the diff for ${pathArg}.`)
      const text = diff.output.trim() || '(no textual changes)'
      return {
        ok: true,
        summary: `Diff for ${pathArg} on ${branch.current || 'HEAD'}`,
        detail: truncate(`${branchLine}\n\n${text}`),
        data: { ok: true, branch: branch.current, path: pathArg, diff: text.slice(0, MAX_OUTPUT_CHARS) },
      }
    }

    const files = snapshot.changedFiles
    const lines = files.map((file) => `${file.indexStatus}${file.worktreeStatus} ${file.path}${file.staged ? ' (staged)' : ''}`)
    return {
      ok: true,
      summary: `${files.length} changed file(s) on ${branch.current || 'HEAD'}`,
      detail: truncate(`${branchLine}\n\n${lines.join('\n') || '(working tree clean)'}`),
      data: {
        ok: true,
        branch: branch.current,
        detached: branch.detached,
        ahead: branch.ahead,
        behind: branch.behind,
        changedFiles: files.slice(0, 200).map((file) => ({ path: file.path, kind: file.kind, scope: file.scope, staged: file.staged })),
        changedFileCount: snapshot.changedFileCount,
      },
    }
  }

  async function readRequirement(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const id = typeof input.args.id === 'string' ? input.args.id.trim() : ''
    if (id) {
      const requirement = await deps.requirementService.get(input.projectId, id)
      if (!requirement) return failure('REQUIREMENT_NOT_FOUND', `Requirement ${id} was not found in this project.`)
      return {
        ok: true,
        summary: `${requirement.title} · ${requirement.status}/${requirement.priority}`,
        detail: truncate(requirement.contentMd),
        data: { ok: true, id: requirement.id, title: requirement.title, status: requirement.status, priority: requirement.priority, tags: requirement.tags, updatedAt: requirement.updatedAt },
      }
    }
    const summaries = await deps.requirementService.list(input.projectId)
    const lines = summaries.map((requirement) => `${requirement.id} [${requirement.status}/${requirement.priority}] ${requirement.title}`)
    return {
      ok: true,
      summary: `${summaries.length} requirement(s)`,
      detail: truncate(lines.join('\n') || '(no requirements)'),
      data: { ok: true, requirements: summaries.slice(0, 100).map((requirement) => ({ id: requirement.id, title: requirement.title, status: requirement.status, priority: requirement.priority, updatedAt: requirement.updatedAt })) },
    }
  }

  async function searchTranscripts(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const query = typeof input.args.query === 'string' ? input.args.query.trim() : ''
    if (!query) return failure('INVALID_ARGS', 'query is required.')
    const limit = Math.min(20, Math.max(1, Math.trunc(Number(input.args.limit) || 5)))
    const summaries = (await deps.transcriptService.listProjectTranscripts(input.projectId)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_TRANSCRIPT_SCAN)
    const needle = query.toLowerCase()
    const matches: Array<{ id: string; title: string; updatedAt: number; excerpt: string }> = []
    for (const summary of summaries) {
      if (matches.length >= limit) break
      const titleHit = summary.title.toLowerCase().includes(needle)
      let excerpt = ''
      if (!titleHit) {
        const session = await deps.transcriptService.getTranscript(input.projectId, summary.id)
        excerpt = session ? excerptAround(session.markdownText, query) : ''
        if (!excerpt) continue
      }
      matches.push({ id: summary.id, title: summary.title, updatedAt: summary.updatedAt, excerpt })
    }
    const lines = matches.map((match) => `${match.id} · ${match.title}${match.excerpt ? `\n  ${match.excerpt}` : ''}`)
    return {
      ok: true,
      summary: `${matches.length} transcript match(es) for "${query}"`,
      detail: truncate(lines.join('\n\n') || '(no matching transcripts)'),
      data: { ok: true, matches },
    }
  }

  async function listRunTasks(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const { tasks, fromConfig } = deps.runTasks.listTasks(input.projectId, input.projectPath)
    // 「没配置任务」是正常状态：返回成功 + 空列表，别让模型和界面把它当工具失败。
    if (tasks.length === 0) {
      return { ok: true, summary: 'No run tasks configured.', data: { ok: true, fromConfig, tasks: [] } }
    }
    const states = deps.runTasks.getState(input.projectId)?.tasks ?? {}
    const lines = tasks.map((task) => {
      const state = states[task.id]
      const bits: string[] = [state?.state ?? 'idle']
      if (state?.url) bits.push(state.url)
      if (state?.warning) bits.push(`warning: ${state.warning}`)
      if (task.enabled === false) bits.push('disabled')
      return `${task.id} [${bits.join(' · ')}] ${task.name}: ${task.command}${task.cwd ? ` (cwd ${task.cwd})` : ''}`
    })
    return {
      ok: true,
      summary: `${tasks.length} run task(s)${fromConfig ? '' : ' (legacy default)'}`,
      detail: truncate(lines.join('\n')),
      data: {
        ok: true,
        fromConfig,
        tasks: tasks.map((task) => ({
          id: task.id,
          name: task.name,
          command: task.command,
          cwd: task.cwd ?? null,
          enabled: task.enabled !== false,
          state: states[task.id]?.state ?? 'idle',
          url: states[task.id]?.url ?? null,
          warning: states[task.id]?.warning ?? null,
        })),
      },
    }
  }

  function findRunTask(input: LocalAgentAppToolInput): { task: RunTask | null; error: LocalAgentAppToolResult | null } {
    const taskId = typeof input.args.taskId === 'string' ? input.args.taskId.trim() : ''
    if (!taskId) return { task: null, error: failure('INVALID_ARGS', 'taskId is required. List the configured run tasks first.') }
    const { tasks } = deps.runTasks.listTasks(input.projectId, input.projectPath)
    const task = tasks.find((entry) => entry.id === taskId) ?? null
    if (!task) return { task: null, error: failure('RUN_TASK_NOT_FOUND', `Run task ${taskId} was not found in this project.`) }
    return { task, error: null }
  }

  async function startRunTask(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const { task, error } = findRunTask(input)
    if (!task) return error as LocalAgentAppToolResult
    const current = deps.runTasks.getState(input.projectId)?.tasks[task.id]
    if (current && (current.state === 'starting' || current.state === 'ready' || current.state === 'running' || current.state === 'stopping')) {
      return {
        ok: true,
        summary: `${task.id} is already ${current.state}.`,
        detail: current.url ? `URL: ${current.url}` : undefined,
        data: { ok: true, taskId: task.id, state: current.state, url: current.url ?? null },
      }
    }
    const started = await deps.runTasks.start(input.projectId, input.projectPath, task)
    const state = deps.runTasks.getState(input.projectId)?.tasks[task.id]
    if (!started || state?.state === 'failed') {
      return failure('RUN_TASK_START_FAILED', state?.error ?? `Run task ${task.id} failed to start.`)
    }
    return {
      ok: true,
      summary: `${task.id} ${state?.state ?? 'started'}${state?.url ? ` · ${state.url}` : ''}`,
      detail: state?.warning ? `warning: ${state.warning}` : undefined,
      data: { ok: true, taskId: task.id, state: state?.state ?? 'starting', url: state?.url ?? null, warning: state?.warning ?? null },
    }
  }

  async function stopRunTask(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const { task, error } = findRunTask(input)
    if (!task) return error as LocalAgentAppToolResult
    const stopped = await deps.runTasks.stop(input.projectId, task.id)
    if (!stopped) return failure('RUN_TASK_STOP_FAILED', `Run task ${task.id} could not be stopped.`)
    return {
      ok: true,
      summary: `${task.id} stopped`,
      data: { ok: true, taskId: task.id, state: 'stopped' },
    }
  }

  async function getRunTaskOutput(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const { task, error } = findRunTask(input)
    if (!task) return error as LocalAgentAppToolResult
    const state = deps.runTasks.getState(input.projectId)?.tasks[task.id]
    const output = deps.runTasks.getTaskOutput(input.projectId, task.id).trim()
    return {
      ok: true,
      summary: `${task.id} ${state?.state ?? 'idle'}${state?.url ? ` · ${state.url}` : ''} · ${output.length} chars`,
      detail: truncate(output || '(no output yet)'),
      data: {
        ok: true,
        taskId: task.id,
        state: state?.state ?? 'idle',
        url: state?.url ?? null,
        warning: state?.warning ?? null,
        error: state?.error ?? null,
        output: output.slice(0, MAX_OUTPUT_CHARS),
      },
    }
  }

  /** 合并入口：一个工具按 action 分发到四个旧 handler，避免模型在 list/start/stop/output 之间选错工具。 */
  async function manageRunTask(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const action = typeof input.args.action === 'string' ? input.args.action.trim() : ''
    switch (action) {
      case 'list':
        return listRunTasks(input)
      case 'start':
        return startRunTask(input)
      case 'stop':
        return stopRunTask(input)
      case 'output':
        return getRunTaskOutput(input)
      default:
        return failure('INVALID_ARGS', 'action must be one of list, start, stop, output.')
    }
  }

  function normalizeForCompare(filePath: string): string {
    const resolved = path.resolve(filePath)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  /**
   * 读图片的图片数据：worker 负责选择目标，这里再做一遍独立安全校验（路径归属、realpath、文件类型、像素/字节上限），
   * 然后缩到 1568 长边并按格式编码，返回 dataUrl（不落盘，由 worker 决定存到哪）。
   */
  async function readImage(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const rawPath = typeof input.args.path === 'string' ? input.args.path.trim() : ''
    if (!rawPath || !path.isAbsolute(rawPath)) return failure('INVALID_ARGS', 'path must be an absolute path.')
    let realPath: string
    try {
      realPath = await fs.realpath(rawPath)
    } catch {
      return failure('FILE_NOT_FOUND', `File not found: ${rawPath}`)
    }
    let stat
    try {
      stat = await fs.stat(realPath)
    } catch (error) {
      return failure('FILE_ERROR', error instanceof Error ? error.message : String(error))
    }
    if (!stat.isFile()) return failure('INVALID_ARGS', `${rawPath} is not a regular file.`)
    if (stat.size > MAX_SOURCE_IMAGE_BYTES) return failure('TOO_LARGE', `Image is larger than ${Math.round(MAX_SOURCE_IMAGE_BYTES / (1024 * 1024))}MB.`)

    // 独立归属校验：项目根目录内，或调用方登记的本次附件白名单（都比 realpath，防符号链接逃逸）。
    const projectReal = await (async () => {
      try {
        return await fs.realpath(input.projectPath)
      } catch {
        return path.resolve(input.projectPath)
      }
    })()
    const normalizedReal = normalizeForCompare(realPath)
    const insideProject = normalizedReal === normalizeForCompare(projectReal) || normalizedReal.startsWith(`${normalizeForCompare(projectReal)}${path.sep}`)
    const allowlist = Array.isArray(input.args.allowedAbsolutePaths) ? (input.args.allowedAbsolutePaths as unknown[]).filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []
    let allowlisted = false
    for (const entry of allowlist) {
      try {
        const entryReal = await fs.realpath(entry)
        if (normalizeForCompare(entryReal) === normalizedReal) {
          allowlisted = true
          break
        }
      } catch {
        // 附件已不存在：跳过该白名单项。
      }
    }
    if (!insideProject && !allowlisted && !isUserHomePath(realPath)) return failure('PATH_DENIED', `${rawPath} is outside the project and home directory, and not attached to this message.`)

    const extensionFormat = imageFormatFromPath(realPath)
    if (!extensionFormat) return failure('UNSUPPORTED_FILE', 'Only PNG and JPEG images can be read.')
    let buffer: Buffer
    try {
      buffer = await fs.readFile(realPath)
    } catch (error) {
      return failure('FILE_ERROR', error instanceof Error ? error.message : String(error))
    }
    if (buffer.byteLength > MAX_SOURCE_IMAGE_BYTES) return failure('TOO_LARGE', `Image is larger than ${Math.round(MAX_SOURCE_IMAGE_BYTES / (1024 * 1024))}MB.`)
    const header = inspectImageHeader(buffer)
    if (!header) return failure('UNSUPPORTED_FILE', `${rawPath} is not a valid PNG/JPEG file.`)
    if (header.format !== extensionFormat) return failure('UNSUPPORTED_FILE', `${rawPath} extension does not match its content.`)
    if (header.width * header.height > MAX_SOURCE_IMAGE_PIXELS) return failure('TOO_LARGE', `Image is larger than ${MAX_SOURCE_IMAGE_PIXELS} pixels.`)

    const image = nativeImage.createFromBuffer(buffer)
    if (image.isEmpty()) return failure('UNSUPPORTED_FILE', `${rawPath} could not be decoded.`)
    const encoded = encodeImageWithinBudget(resizeToFit(image, MAX_OUTPUT_IMAGE_DIMENSION), header.format)
    if (!encoded) return failure('TOO_LARGE', 'Image is still too large after compression.')
    return {
      ok: true,
      summary: `Read image ${path.basename(realPath)} (${encoded.width}×${encoded.height})`,
      data: {
        ok: true,
        dataUrl: `data:${encoded.mimeType};base64,${encoded.buffer.toString('base64')}`,
        mimeType: encoded.mimeType,
        bytes: encoded.buffer.byteLength,
        width: encoded.width,
        height: encoded.height,
        sourceWidth: header.width,
        sourceHeight: header.height,
      },
    }
  }

  async function runBrowserTool(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    const outcome = await deps.browserAgent.executeTool({
      name: input.name,
      args: input.args,
      projectId: input.projectId,
      projectPath: input.projectPath,
      threadId: input.threadId,
      runId: input.runId,
      ...(input.browserScopeId ? { scopeId: input.browserScopeId } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    })
    return {
      ok: outcome.ok,
      summary: outcome.summary,
      ...(outcome.detail ? { detail: outcome.detail } : {}),
      ...(outcome.data ? { data: outcome.data } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
      ...(outcome.code ? { code: outcome.code } : {}),
      ...(outcome.image ? { image: outcome.image } : {}),
    }
  }

  async function setThreadTitle(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    // 工具面里带着这条能力时（子代理前缀与主对话一致），子代理仍不得改会话标题。
    if (input.subagent) return failure('MAIN_AGENT_ONLY', 'Only the main agent can name this conversation. Leave the title alone and report any suggested title to the parent agent instead.')
    const title = typeof input.args.title === 'string' ? input.args.title.trim() : ''
    if (!title) return failure('INVALID_ARGS', 'title is required and must be a non-empty string.')
    const threadId = input.threadId ?? input.runId
    const result = await deps.threadTitles.applyThreadTitle({ projectId: input.projectId, threadId, title, locked: false })
    if (!result.ok) {
      if (result.reason === 'user-locked') return failure('TITLE_LOCKED', 'The user renamed this conversation; its title is theirs and must stay unchanged. Do not retry.')
      return failure(result.reason === 'empty-title' ? 'INVALID_ARGS' : 'THREAD_NOT_FOUND', `Failed to set the conversation title (${result.reason ?? 'unknown'}).`)
    }
    return {
      ok: true,
      summary: `Conversation titled “${title.slice(0, 80)}”`,
      data: { ok: true, title: title.slice(0, 80) },
    }
  }

  function dispatch(input: LocalAgentAppToolInput): Promise<LocalAgentAppToolResult> {
    if (input.name.startsWith('browser_')) return runBrowserTool(input)
    switch (input.name) {
      case 'app_read_image':
        return readImage(input)
      case 'app_set_thread_title':
        return setThreadTitle(input)
      case 'app_git_diff':
        return gitDiff(input)
      case 'app_read_requirement':
        return readRequirement(input)
      case 'app_search_transcripts':
        return searchTranscripts(input)
      case 'app_manage_run_task':
        return manageRunTask(input)
      case 'app_list_run_tasks':
        return listRunTasks(input)
      case 'app_start_run_task':
        return startRunTask(input)
      case 'app_stop_run_task':
        return stopRunTask(input)
      case 'app_get_run_task_output':
        return getRunTaskOutput(input)
      default:
        return Promise.resolve(failure('UNKNOWN_APP_TOOL', `Unknown app tool: ${input.name}`))
    }
  }

  return { execute: dispatch }
}
