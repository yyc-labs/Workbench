import { RemoteProtocolError } from '../../../../../../../packages/remote-protocol/src'
import type { RunTaskState } from '../../../../../shared/runTasks'
import { resolveRemoteProjectPath } from '../../files/project-path-lookup'
import type { RemoteRouterDeps } from '../context'

/** 单次下发的变更文件上限：手机上只用来“知道改了什么”，不是 diff 查看器。 */
const CHANGED_FILES_LIMIT = 200
const DEFAULT_TASK_OUTPUT_BYTES = 8 * 1024
const ACTIVE_TASK_STATES = new Set<RunTaskState>(['starting', 'waiting', 'ready', 'running', 'stopping'])

function requireProjectPath(deps: RemoteRouterDeps, projectId: string): string {
  const projectPath = resolveRemoteProjectPath(deps.loadConfig(), projectId)
  if (!projectPath) throw new RemoteProtocolError('NOT_FOUND', 'Project not found.')
  return projectPath
}

/**
 * Git 只读视图。用 `lightweight` 快照：只需要分支与变更列表，不拉提交历史，
 * 手机打开项目时不该付一次完整快照的进程代价。写操作一律不在远程暴露（见 boundary 文档第二类）。
 */
export async function getGitStatus(deps: RemoteRouterDeps, params: { projectId: string }) {
  const projectPath = requireProjectPath(deps, params.projectId)
  const snapshot = await deps.git.readGitRepositorySnapshot(projectPath, 'remote-view', { lightweight: true, changedFilesLimit: CHANGED_FILES_LIMIT })
  const changedFiles = snapshot.changedFiles ?? []
  return {
    projectId: params.projectId,
    isRepository: snapshot.isGitRepository,
    ...(snapshot.repoRoot ? { repoRoot: snapshot.repoRoot } : {}),
    branch: snapshot.branch?.current ?? '',
    upstream: snapshot.branch?.upstream ?? null,
    ahead: snapshot.branch?.ahead ?? 0,
    behind: snapshot.branch?.behind ?? 0,
    detached: snapshot.branch?.detached === true,
    hasConflicts: changedFiles.some((file) => file.scope === 'conflicted'),
    changedFileCount: snapshot.changedFileCount ?? changedFiles.length,
    changedFiles: changedFiles.slice(0, CHANGED_FILES_LIMIT).map((file) => ({ path: file.path, scope: file.scope, kind: file.kind })),
    truncated: snapshot.changedFilesSuppressed === true || changedFiles.length >= CHANGED_FILES_LIMIT,
    ...(snapshot.error ? { error: snapshot.error } : {}),
  }
}

/**
 * 运行任务只读状态：合并「配置里的任务」与「运行中的进度」，让手机看到全貌
 * （配了但没跑的显示 idle，跑到一半被删配置的也照样报出来）。
 */
export function getTasksStatus(deps: RemoteRouterDeps, params: { projectId: string }) {
  const projectPath = requireProjectPath(deps, params.projectId)
  let configured: Array<{ id: string; name?: string }> = []
  try {
    configured = deps.runTasks.getConfig(projectPath).config?.tasks ?? []
  } catch {
    // 配置文件读不出来不影响展示实时状态。
    configured = []
  }
  const state = deps.runTasks.getState(params.projectId)
  const tasks = configured.map((task) => {
    const view = state?.tasks?.[task.id]
    return {
      taskId: task.id,
      ...(task.name ? { name: task.name } : {}),
      state: view?.state ?? 'idle',
      ...(view?.urls?.length ? { urls: view.urls } : view?.url ? { urls: [view.url] } : {}),
      ...(view?.error ? { error: view.error } : {}),
      ...(view?.warning ? { warning: view.warning } : {}),
      ...(typeof view?.startedAt === 'number' ? { startedAt: view.startedAt } : {}),
    }
  })
  for (const [taskId, view] of Object.entries(state?.tasks ?? {})) {
    if (tasks.some((task) => task.taskId === taskId)) continue
    tasks.push({
      taskId,
      state: view.state,
      ...(view.urls?.length ? { urls: view.urls } : view.url ? { urls: [view.url] } : {}),
    })
  }
  return { projectId: params.projectId, tasks, running: tasks.some((task) => ACTIVE_TASK_STATES.has(task.state as RunTaskState)) }
}

/** 单个任务日志尾部：只回最后一段文本，避免把整份构建日志塞进 64KB 帧。 */
export function getTaskOutput(deps: RemoteRouterDeps, params: { projectId: string; taskId: string; maxBytes?: number }) {
  requireProjectPath(deps, params.projectId)
  const raw = deps.runTasks.getTaskOutput(params.projectId, params.taskId) ?? ''
  const maxBytes = params.maxBytes ?? DEFAULT_TASK_OUTPUT_BYTES
  if (raw.length <= maxBytes) return { projectId: params.projectId, taskId: params.taskId, content: raw, truncated: false }
  return { projectId: params.projectId, taskId: params.taskId, content: raw.slice(-maxBytes), truncated: true }
}
