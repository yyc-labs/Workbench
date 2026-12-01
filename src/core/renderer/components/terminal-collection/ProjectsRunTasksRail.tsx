import { ChevronRight, CircleStop, ListTree, Play } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { getEffectiveRunTasks, runTaskProcessKey, type RunTask } from '../../../shared/runTasks'
import { parseTerminalProcessKey, sortProjectsByRecency } from '../../../shared/terminals'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { isRunTaskActive, runTaskDotClass } from '../run-tasks/runTasks.helpers'

const RAIL_WIDTH = 264

interface ProjectsRunTasksRailProps {
  /** 右侧终端面板当前聚焦的项目（高亮 + 展开目标）。 */
  focusProjectId?: string
  /** 点选项目/任务时把右侧面板切到该项目（无终端也会生成空态分组）。 */
  onFocusProject: (projectId: string) => void
}

/**
 * 终端独立窗口左栏：按项目聚合「启动任务」。
 * runTaskConfigs 在主流程里是按项目惰性加载的，这里为本窗口的 store 实例
 * 批量补齐全部项目的配置，配合 RUN_TASK_PROGRESS / CONFIG_CHANGED 扇出保持实时。
 */
function ProjectsRunTasksRailInner({ focusProjectId, onFocusProject }: ProjectsRunTasksRailProps) {
  const { t } = useI18n()
  const projects = useAppStore((s) => s.projects)
  const runTaskConfigs = useAppStore((s) => s.runTaskConfigs)
  const runTaskStates = useAppStore((s) => s.runTaskStates)
  const inventory = useAppStore((s) => s.terminalInventory)
  const loadRunTaskConfig = useAppStore((s) => s.loadRunTaskConfig)
  const startRunTask = useAppStore((s) => s.startRunTask)
  const stopRunTask = useAppStore((s) => s.stopRunTask)
  const startAllRunTasks = useAppStore((s) => s.startAllRunTasks)
  const stopAllRunTasks = useAppStore((s) => s.stopAllRunTasks)
  const setCollectionActiveProject = useAppStore((s) => s.setCollectionActiveProject)
  const setCollectionActiveKey = useAppStore((s) => s.setCollectionActiveKey)

  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  /** 进行中的操作：`${projectId}:${taskId}`，任务级操作用 `*`。 */
  const [pendingAction, setPendingAction] = useState<string | null>(null)

  const sortedProjects = useMemo(() => sortProjectsByRecency(projects), [projects])

  useEffect(() => {
    for (const project of sortedProjects) {
      if (project.path && runTaskConfigs[project.id] === undefined) void loadRunTaskConfig(project.id, project.path)
    }
  }, [loadRunTaskConfig, runTaskConfigs, sortedProjects])

  const keysByProject = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const snapshot of inventory) {
      const parsed = parseTerminalProcessKey(snapshot.processId)
      if (!parsed) continue
      const bucket = map.get(parsed.projectId)
      if (bucket) bucket.add(snapshot.processId)
      else map.set(parsed.projectId, new Set([snapshot.processId]))
    }
    return map
  }, [inventory])

  const focusProject = useCallback(
    (projectId: string) => {
      onFocusProject(projectId)
      setCollectionActiveProject(projectId)
    },
    [onFocusProject, setCollectionActiveProject],
  )

  const toggleExpand = useCallback(
    (projectId: string) => {
      focusProject(projectId)
      setExpandedIds((prev) => {
        const next = new Set(prev)
        if (next.has(projectId)) next.delete(projectId)
        else next.add(projectId)
        return next
      })
    },
    [focusProject],
  )

  const selectTaskTerminal = useCallback(
    (projectId: string, task: RunTask) => {
      focusProject(projectId)
      const processKey = runTaskProcessKey(projectId, task.id)
      if (keysByProject.get(projectId)?.has(processKey)) setCollectionActiveKey(processKey)
    },
    [focusProject, keysByProject, setCollectionActiveKey],
  )

  const handleStartTask = useCallback(
    async (projectId: string, projectPath: string, task: RunTask) => {
      const actionKey = `${projectId}:${task.id}`
      setPendingAction(actionKey)
      try {
        const started = await startRunTask(projectId, projectPath, task)
        if (started) setCollectionActiveKey(runTaskProcessKey(projectId, task.id))
      } finally {
        setPendingAction((prev) => (prev === actionKey ? null : prev))
      }
    },
    [setCollectionActiveKey, startRunTask],
  )

  const handleStopTask = useCallback(
    async (projectId: string, task: RunTask) => {
      const actionKey = `${projectId}:${task.id}`
      setPendingAction(actionKey)
      try {
        await stopRunTask(projectId, task.id)
      } finally {
        setPendingAction((prev) => (prev === actionKey ? null : prev))
      }
    },
    [stopRunTask],
  )

  const handleToggleAll = useCallback(
    async (projectId: string, projectPath: string, anyActive: boolean) => {
      const actionKey = `${projectId}:*`
      setPendingAction(actionKey)
      try {
        if (anyActive) await stopAllRunTasks(projectId)
        else await startAllRunTasks(projectId, projectPath)
      } finally {
        setPendingAction((prev) => (prev === actionKey ? null : prev))
      }
    },
    [startAllRunTasks, stopAllRunTasks],
  )

  const totalActive = useMemo(() => {
    let count = 0
    for (const project of sortedProjects) {
      const states = runTaskStates[project.id]
      if (!states) continue
      for (const taskState of Object.values(states)) if (isRunTaskActive(taskState.state)) count += 1
    }
    return count
  }, [runTaskStates, sortedProjects])

  return (
    <div className="flex h-full shrink-0 flex-col border-r border-[color:var(--color-border)] bg-[color:var(--color-card)]" style={{ width: RAIL_WIDTH }}>
      <div className="app-chrome flex shrink-0 items-center gap-1.5 border-b border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] px-3 text-[11px] font-medium text-[color:var(--color-foreground)]" style={{ height: 34 }} title={t('terminalCollection.windowProjectsHint')}>
        <ListTree className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
        <span className="min-w-0 flex-1 truncate">{t('terminalCollection.windowProjects')}</span>
        {totalActive > 0 && <span className="shrink-0 rounded-full bg-[color:var(--color-success-background)] px-1.5 py-0.5 text-[10px] font-medium text-[color:var(--color-success)]">{t('terminalCollection.runningCount', { n: totalActive })}</span>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {sortedProjects.length === 0 && <p className="px-3 py-4 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('terminalCollection.noProjectsHint')}</p>}
        {sortedProjects.map((project) => {
          const config = runTaskConfigs[project.id]
          const states = runTaskStates[project.id]
          const tasks = config === undefined ? [] : getEffectiveRunTasks(project, config).tasks.map((item) => item.task)
          const activeCount = tasks.filter((task) => isRunTaskActive(states?.[task.id]?.state)).length
          const failed = tasks.some((task) => states?.[task.id]?.state === 'failed')
          const expanded = expandedIds.has(project.id) || project.id === focusProjectId
          const terminalCount = keysByProject.get(project.id)?.size ?? 0
          const projectName = project.customName?.trim() || project.name?.trim() || project.id
          const bulkPending = pendingAction === `${project.id}:*`
          return (
            <div key={project.id} className="px-1.5 py-0.5">
              <div
                className={`group/project flex cursor-pointer items-center gap-1.5 rounded-[8px] px-1.5 py-1.5 text-[11px] transition-colors ${project.id === focusProjectId ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/45'}`}
                onClick={() => toggleExpand(project.id)}
              >
                <ChevronRight className={`h-3 w-3 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`} />
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${failed ? 'bg-[color:var(--color-destructive)]' : activeCount > 0 ? 'bg-[color:var(--color-success)]' : 'bg-transparent'}`} />
                <span className="min-w-0 flex-1 truncate font-medium text-[color:var(--color-foreground)]">{projectName}</span>
                {activeCount > 0 && <span className="shrink-0 text-[10px] text-[color:var(--color-success)]">{activeCount}</span>}
                {terminalCount > 0 && <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.terminalCount', { n: terminalCount })}</span>}
                {config !== undefined && tasks.length > 0 && (
                  <button
                    type="button"
                    className="quiet-control inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] opacity-0 transition-opacity hover:text-[color:var(--color-foreground)] group-hover/project:opacity-100"
                    title={t(activeCount > 0 ? 'runTasks.stopAll' : 'runTasks.startAll')}
                    disabled={bulkPending}
                    onClick={(event) => {
                      event.stopPropagation()
                      void handleToggleAll(project.id, project.path, activeCount > 0)
                    }}
                  >
                    {bulkPending ? <Play className="h-3 w-3 animate-pulse" /> : activeCount > 0 ? <CircleStop className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  </button>
                )}
              </div>
              {expanded && (
                <div className="mt-0.5 pl-4">
                  {config === undefined && <p className="px-1.5 py-1 text-[10px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.loadingTasks')}</p>}
                  {config !== undefined && tasks.length === 0 && <p className="px-1.5 py-1 text-[10px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.noRunTasks')}</p>}
                  {tasks.map((task) => {
                    const taskState = states?.[task.id]?.state ?? 'stopped'
                    const active = isRunTaskActive(taskState)
                    const actionKey = `${project.id}:${task.id}`
                    const taskPending = pendingAction === actionKey
                    const hasTerminal = keysByProject.get(project.id)?.has(runTaskProcessKey(project.id, task.id)) ?? false
                    return (
                      <div
                        key={task.id}
                        className="group/task flex cursor-pointer items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/45"
                        title={`${task.name} · ${task.command}${hasTerminal ? ` · ${t('terminalCollection.openTaskTerminal')}` : ''}`}
                        onClick={() => selectTaskTerminal(project.id, task)}
                      >
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${runTaskDotClass(active || taskState === 'failed' ? taskState : undefined)}`} />
                        <span className="min-w-0 flex-1 truncate">{task.name}</span>
                        <span className="shrink-0 text-[10px]">{t(`runTasks.taskState.${taskPending && !active ? 'starting' : taskState}`)}</span>
                        <button
                          type="button"
                          className="quiet-control inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] opacity-0 transition-opacity hover:text-[color:var(--color-foreground)] group-hover/task:opacity-100"
                          title={t(active || taskState === 'failed' || taskState === 'waiting' ? 'runTasks.quickCard.stopTask' : 'runTasks.quickCard.startTask', { name: task.name })}
                          disabled={taskPending}
                          onClick={(event) => {
                            event.stopPropagation()
                            if (active || taskState === 'waiting') void handleStopTask(project.id, task)
                            else void handleStartTask(project.id, project.path, task)
                          }}
                        >
                          {taskPending ? <span className="h-2.5 w-2.5 animate-spin rounded-full border border-[color:var(--color-muted-foreground)] border-t-transparent" /> : active || taskState === 'failed' || taskState === 'waiting' ? <CircleStop className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export const ProjectsRunTasksRail = memo(ProjectsRunTasksRailInner)
