import { useCallback, useEffect, useState } from 'react'
import type { CliTool, ProjectInfo } from '../../shared/types'
import { isTmuxRuntimeEntry } from '../lib/runtimePresentation'
import { useAppStore } from '../stores/appStore'
import { useAiRuntimeProfileActions } from './useAiRuntimeProfileActions'

export type ProjectContextMenuTarget = Pick<ProjectInfo, 'id' | 'path'> & {
  pinned?: boolean
  aiRuntimeProfileId?: string
  cli?: CliTool
}

export type ProjectContextMenuAiCommitStatus = 'idle' | 'running' | 'success' | 'error'

type ProjectContextMenuOptions = {
  /** 为 false 时暂停 AI Commit 状态订阅（首页卡片只在菜单打开时订阅）。 */
  enabled?: boolean
  /** 动作完成后的宿主回调（最近项目抽屉用它顺便收起抽屉）。 */
  onActionComplete?: () => void
}

const ACTIVE_RUN_TASK_STATES = new Set(['starting', 'waiting', 'ready', 'running', 'stopping'])

/**
 * 项目卡片右键菜单的统一宿主逻辑：运行时/开发进程状态、终端与启停 busy 态、
 * AI Commit 状态订阅、配置档动作、打开目录/终端/VS Code、固定项目都收在这里。
 *
 * 返回的 `cardContextMenuProps` 可直接展开给 CardContextMenu；
 * 页签跳转、元数据、移除项目、文档链接等宿主差异仍由调用方补充。
 */
export function useProjectContextMenuProps(project: ProjectContextMenuTarget | undefined, options: ProjectContextMenuOptions = {}) {
  const { enabled = true, onActionComplete } = options
  const projectId = project?.id
  const projectPath = project?.path

  const startAllRunTasks = useAppStore((s) => s.startAllRunTasks)
  const stopAllRunTasks = useAppStore((s) => s.stopAllRunTasks)
  const stopProject = useAppStore((s) => s.stopProject)
  const startRuntime = useAppStore((s) => s.startRuntime)
  const stopRuntime = useAppStore((s) => s.stopRuntime)
  const openTerminal = useAppStore((s) => s.openTerminal)
  const togglePin = useAppStore((s) => s.togglePin)
  const devStatus = useAppStore((s) => (projectId ? (s.processes[projectId]?.status ?? 'stopped') : 'stopped'))
  const runTaskStates = useAppStore((s) => (projectId ? s.runTaskStates[projectId] : undefined))
  const session = useAppStore((s) => (projectId ? s.sessions[projectId] : undefined))
  const runtimeEntry = useAppStore((s) => (projectId ? s.runtimeEntries[projectId] : undefined))
  const aiEnvironmentMode = useAppStore((s) => s.config.aiEnvironment?.mode)
  const profile = useAiRuntimeProfileActions(project)

  const [isOpeningTerminal, setIsOpeningTerminal] = useState(false)
  const [isStartingRuntime, setIsStartingRuntime] = useState(false)
  const [isStoppingRuntime, setIsStoppingRuntime] = useState(false)
  const [runtimeStartError, setRuntimeStartError] = useState<string | null>(null)
  const [aiCommitStatus, setAiCommitStatus] = useState<ProjectContextMenuAiCommitStatus>('idle')

  useEffect(() => {
    if (!enabled || !projectId) return
    const api = window.electronAPI
    if (typeof api.onAiCommitStatus !== 'function') return

    const cleanup = api.onAiCommitStatus(({ projectId: pid, status }) => {
      if (pid !== projectId) return
      setAiCommitStatus(status)
    })

    void (async () => {
      if (typeof api.getAiCommitState !== 'function') return
      try {
        const state = await api.getAiCommitState(projectId)
        setAiCommitStatus(state?.status ?? 'idle')
      } catch {
        // ignore restore failures
      }
    })()

    return cleanup
  }, [enabled, projectId])

  const runAction = useCallback(
    async <T>(action: () => T | Promise<T>): Promise<T> => {
      const result = await action()
      onActionComplete?.()
      return result
    },
    [onActionComplete],
  )

  const openRuntimeTerminal = useCallback(async () => {
    if (!projectId || isOpeningTerminal) return
    setIsOpeningTerminal(true)
    try {
      await openTerminal(projectId, session?.status)
    } finally {
      setTimeout(() => setIsOpeningTerminal(false), 400)
    }
  }, [isOpeningTerminal, openTerminal, projectId, session?.status])

  const startRuntimeForProject = useCallback(async () => {
    if (!projectId || isStartingRuntime) return
    setIsStartingRuntime(true)
    setRuntimeStartError(null)
    try {
      await startRuntime(projectId)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setRuntimeStartError(message)
      throw err
    } finally {
      setIsStartingRuntime(false)
    }
  }, [isStartingRuntime, projectId, startRuntime])

  const stopRuntimeForProject = useCallback(async () => {
    if (!projectId || isStoppingRuntime) return
    setIsStoppingRuntime(true)
    try {
      await stopRuntime(projectId)
    } finally {
      setIsStoppingRuntime(false)
    }
  }, [isStoppingRuntime, projectId, stopRuntime])

  const startProjectTasks = useCallback(async () => {
    if (!projectId) return
    await startAllRunTasks(projectId, projectPath ?? '')
  }, [projectId, projectPath, startAllRunTasks])

  const stopProjectTasks = useCallback(async () => {
    if (!projectId) return
    await stopAllRunTasks(projectId)
    await stopProject(projectId)
  }, [projectId, stopAllRunTasks, stopProject])

  const handleAiAutoCommit = useCallback(async () => {
    if (!projectId || !projectPath || aiCommitStatus === 'running') return
    try {
      setAiCommitStatus('running')
      const ok = await window.electronAPI.runAiCommit(projectId, projectPath)
      if (!ok) setAiCommitStatus('error')
    } catch (err) {
      console.error('[project-context-menu] ai auto commit failed:', err)
      setAiCommitStatus('error')
    }
  }, [aiCommitStatus, projectId, projectPath])

  const isDevRunning = devStatus === 'running'
  const isDevStopping = devStatus === 'stopping'
  const runTasksActive = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => ACTIVE_RUN_TASK_STATES.has(item.state)))
  const isAnyRunTaskStopping = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'stopping'))
  const isRuntimeActive = session?.status === 'attached' || session?.status === 'detached'

  const cardContextMenuProps = {
    isRuntimeActive,
    usesTmuxRuntime: isTmuxRuntimeEntry(runtimeEntry, aiEnvironmentMode),
    isDevRunning: isDevRunning || runTasksActive,
    isDevStopping: isDevStopping || isAnyRunTaskStopping,
    isOpeningTerminal,
    isStartingRuntime,
    isStoppingRuntime,
    currentCli: profile.currentCli,
    defaultRuntimeProfileLabel: profile.defaultRuntimeProfileLabel,
    defaultRuntimeProfileCli: profile.defaultRuntimeProfileCli,
    isUsingDefaultAiRuntimeProfile: !profile.hasProjectAiRuntimeOverride,
    currentRuntimeProfileLabel: profile.currentRuntimeProfileLabel,
    currentRuntimeProfileId: profile.currentRuntimeProfile.id,
    aiRuntimeProfiles: profile.aiRuntimeProfiles,
    isPinned: project?.pinned,
    onStartRuntime: () => runAction(startRuntimeForProject),
    onStopRuntime: () => runAction(stopRuntimeForProject),
    onOpenTerminal: () => runAction(openRuntimeTerminal),
    onSwitchCli: () => runAction(profile.handleSwitchCli),
    onSelectAiRuntimeProfile: (profileId: string) => runAction(() => profile.handleSelectAiRuntimeProfile(profileId)),
    onUseAiRuntimeProfile: (profileId: string) => runAction(() => profile.handleUseAiRuntimeProfileOnce(profileId)),
    onSwitchAndUseAiRuntimeProfile: (profileId: string) => runAction(() => profile.handleSwitchAndUseAiRuntimeProfile(profileId)),
    onStartProject: () => runAction(startProjectTasks),
    onStopProject: () => runAction(stopProjectTasks),
    onAiAutoCommit: () => runAction(handleAiAutoCommit),
    aiCommitStatus,
    onOpenFolder: () => runAction(() => window.electronAPI.openFolder(projectPath ?? '')),
    onOpenPathTerminal: () => runAction(() => window.electronAPI.openPathTerminal(projectPath ?? '')),
    onOpenVsCode: () => runAction(() => window.electronAPI.openInVsCode(projectPath ?? '')),
    onTogglePin: () =>
      runAction(async () => {
        if (projectId) await togglePin(projectId)
      }),
  }

  return { cardContextMenuProps, runtimeStartError, openRuntimeTerminal, startProjectTasks, stopProjectTasks }
}
