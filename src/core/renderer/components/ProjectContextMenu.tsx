import { memo, useCallback, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { defaultAiRuntimeProfiles, getAiRuntimeProfileCli, getAiRuntimeProfileLabel, resolveAiRuntimeProfile, resolveProjectAiRuntimeProfileId } from '../../shared/aiRuntimeProfiles'
import type { AiCommitStatus, CliTool, ProjectInfo } from '../../shared/types'
import { isTmuxRuntimeEntry } from '../lib/runtimePresentation'
import { useProjectDocLinks } from '../pages/detail/useProjectDocLinks'
import { useAppStore } from '../stores/appStore'
import { CardContextMenu, type CardContextMenuInfo } from './CardContextMenu'

export type ProjectContextMenuProps = {
  project: ProjectInfo
  x: number
  y: number
  zIndex?: number
  onClose: () => void
  /** 任一菜单动作执行完后调用，宿主据此收起自己（抽屉收起抽屉、首页轨道只收菜单）。 */
  onActionComplete: () => void
  onEditMetadata: (projectId: string) => void
  /** 右键「启动/停止」按钮时打开运行任务配置；弹窗由宿主层持有，避免菜单卸载带走弹窗。 */
  onOpenRunConfig: () => void
}

/**
 * 项目卡片的通用右键菜单：启动/停止、终端、AI 运行时、固定、页面直达、文件系统动作与文档链接。
 * 「全部项目」抽屉与首页最近项目轨道共用，只负责菜单本体，元信息/运行配置弹窗由宿主挂载。
 */
export const ProjectContextMenu = memo(function ProjectContextMenu({ project, x, y, zIndex, onClose, onActionComplete, onEditMetadata, onOpenRunConfig }: ProjectContextMenuProps) {
  const navigate = useNavigate()
  const updateLastOpened = useAppStore((s) => s.updateLastOpened)
  const stopProject = useAppStore((s) => s.stopProject)
  const startAllRunTasks = useAppStore((s) => s.startAllRunTasks)
  const stopAllRunTasks = useAppStore((s) => s.stopAllRunTasks)
  const startRuntime = useAppStore((s) => s.startRuntime)
  const stopRuntime = useAppStore((s) => s.stopRuntime)
  const openTerminal = useAppStore((s) => s.openTerminal)
  const setProjectCli = useAppStore((s) => s.setProjectCli)
  const setProjectAiRuntimeProfile = useAppStore((s) => s.setProjectAiRuntimeProfile)
  const togglePin = useAppStore((s) => s.togglePin)
  const devStatus = useAppStore((s) => s.processes[project.id]?.status ?? 'stopped')
  const runTaskStates = useAppStore((s) => s.runTaskStates[project.id])
  const session = useAppStore((s) => s.sessions[project.id])
  const runtimeEntry = useAppStore((s) => s.runtimeEntries[project.id])
  const aiEnvironmentMode = useAppStore((s) => s.config.aiEnvironment?.mode)
  const aiRuntimeProfilesConfig = useAppStore((s) => s.config.aiRuntimeProfiles ?? [])
  const activeAiRuntimeProfileId = useAppStore((s) => s.config.activeAiRuntimeProfileId)
  const [isOpeningTerminal, setIsOpeningTerminal] = useState(false)
  const [isStartingRuntime, setIsStartingRuntime] = useState(false)
  const [isStoppingRuntime, setIsStoppingRuntime] = useState(false)

  const aiRuntimeProfiles = aiRuntimeProfilesConfig.length > 0 ? aiRuntimeProfilesConfig : defaultAiRuntimeProfiles()
  const defaultRuntimeProfile = resolveAiRuntimeProfile(aiRuntimeProfiles, activeAiRuntimeProfileId)
  const defaultRuntimeProfileLabel = getAiRuntimeProfileLabel(defaultRuntimeProfile)
  const defaultRuntimeProfileCli: CliTool = getAiRuntimeProfileCli(defaultRuntimeProfile)
  const hasProjectAiRuntimeOverride = Boolean(project.aiRuntimeProfileId?.trim() || project.cli)
  const currentRuntimeProfileId = resolveProjectAiRuntimeProfileId(project, activeAiRuntimeProfileId)
  const currentRuntimeProfile = resolveAiRuntimeProfile(aiRuntimeProfiles, currentRuntimeProfileId, project.cli)
  const currentRuntimeProfileLabel = getAiRuntimeProfileLabel(currentRuntimeProfile, project.cli)
  const currentCli: CliTool = getAiRuntimeProfileCli(currentRuntimeProfile, project.cli)
  const isDevRunning = devStatus === 'running'
  const isDevStopping = devStatus === 'stopping'
  const hasActiveRunTasks = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'starting' || item.state === 'waiting' || item.state === 'ready' || item.state === 'running' || item.state === 'stopping'))
  const isAnyRunTaskStopping = Boolean(runTaskStates && Object.values(runTaskStates).some((item) => item.state === 'stopping'))
  // The context menu reflects the unified run-task pipeline, not the legacy
  // bare-process state alone.
  const isMenuDevRunning = isDevRunning || hasActiveRunTasks
  const isMenuDevStopping = isDevStopping || isAnyRunTaskStopping
  const isRuntimeAttached = session?.status === 'attached'
  const isRuntimeDetached = session?.status === 'detached'
  const isRuntimeActive = isRuntimeAttached || isRuntimeDetached
  const usesTmuxRuntime = isTmuxRuntimeEntry(runtimeEntry, aiEnvironmentMode)
  const aiCommitStatus: AiCommitStatus = 'idle'
  const { docMenuItems, docLinkTagOptions, defaultDocLink, handleOpenDocMenuItem } = useProjectDocLinks({ project })

  const handleActionAndDismiss = useCallback(
    async (action: () => void | Promise<unknown>) => {
      await action()
      onActionComplete()
    },
    [onActionComplete],
  )

  const info: CardContextMenuInfo = {
    items: docMenuItems.map((item) => ({
      ...item,
      onOpen: () => handleActionAndDismiss(() => handleOpenDocMenuItem(item.linkId ?? '')),
    })),
    tagOptions: docLinkTagOptions,
    onOpenDefault: defaultDocLink ? () => handleActionAndDismiss(() => handleOpenDocMenuItem(defaultDocLink.id)) : undefined,
  }

  const handleSelectAiRuntimeProfile = useCallback(
    (profileId: string) => {
      void setProjectAiRuntimeProfile(project.id, profileId)
    },
    [project.id, setProjectAiRuntimeProfile],
  )

  const handleUseAiRuntimeProfileOnce = useCallback(
    async (profileId: string) => {
      await startRuntime(project.id, profileId || defaultRuntimeProfile.id)
    },
    [defaultRuntimeProfile.id, project.id, startRuntime],
  )

  const handleSwitchAndUseAiRuntimeProfile = useCallback(
    async (profileId: string) => {
      await setProjectAiRuntimeProfile(project.id, profileId)
      await startRuntime(project.id, profileId || defaultRuntimeProfile.id)
    },
    [defaultRuntimeProfile.id, project.id, setProjectAiRuntimeProfile, startRuntime],
  )

  const handleSwitchCli = useCallback(() => {
    const currentIndex = aiRuntimeProfiles.findIndex((profile) => profile.id === currentRuntimeProfile.id)
    const nextProfile = aiRuntimeProfiles[(currentIndex + 1 + aiRuntimeProfiles.length) % aiRuntimeProfiles.length]
    if (nextProfile) {
      void setProjectAiRuntimeProfile(project.id, nextProfile.id)
      return
    }
    void setProjectCli(project.id, currentCli === 'codex' ? 'claude' : 'codex')
  }, [aiRuntimeProfiles, currentCli, currentRuntimeProfile.id, project.id, setProjectAiRuntimeProfile, setProjectCli])

  const handleOpenTerminal = useCallback(async () => {
    if (isOpeningTerminal) return
    setIsOpeningTerminal(true)
    try {
      await openTerminal(project.id, session?.status)
    } finally {
      window.setTimeout(() => setIsOpeningTerminal(false), 400)
    }
  }, [isOpeningTerminal, openTerminal, project.id, session?.status])

  const handleStartRuntime = useCallback(async () => {
    if (isStartingRuntime) return
    setIsStartingRuntime(true)
    try {
      await startRuntime(project.id)
    } finally {
      setIsStartingRuntime(false)
    }
  }, [isStartingRuntime, project.id, startRuntime])

  const handleStopRuntime = useCallback(async () => {
    if (isStoppingRuntime) return
    setIsStoppingRuntime(true)
    try {
      await stopRuntime(project.id)
    } finally {
      setIsStoppingRuntime(false)
    }
  }, [isStoppingRuntime, project.id, stopRuntime])

  // Unified start/stop: everything goes through the run-task pipeline.
  const handleStartProjectTasks = useCallback(() => {
    void startAllRunTasks(project.id, project.path)
  }, [project.id, project.path, startAllRunTasks])

  const handleStopProjectTasks = useCallback(() => {
    void (async () => {
      await stopAllRunTasks(project.id)
      await stopProject(project.id)
    })()
  }, [project.id, stopAllRunTasks, stopProject])

  return (
    <CardContextMenu
      x={x}
      y={y}
      zIndex={zIndex}
      onClose={onClose}
      isRuntimeActive={isRuntimeActive}
      usesTmuxRuntime={usesTmuxRuntime}
      isDevRunning={isMenuDevRunning}
      isDevStopping={isMenuDevStopping}
      isOpeningTerminal={isOpeningTerminal}
      isStartingRuntime={isStartingRuntime}
      isStoppingRuntime={isStoppingRuntime}
      currentCli={currentCli}
      defaultRuntimeProfileLabel={defaultRuntimeProfileLabel}
      defaultRuntimeProfileCli={defaultRuntimeProfileCli}
      isUsingDefaultAiRuntimeProfile={!hasProjectAiRuntimeOverride}
      currentRuntimeProfileLabel={currentRuntimeProfileLabel}
      currentRuntimeProfileId={currentRuntimeProfile.id}
      aiRuntimeProfiles={aiRuntimeProfiles}
      isPinned={project.pinned}
      onStartRuntime={() => handleActionAndDismiss(handleStartRuntime)}
      onStopRuntime={() => handleActionAndDismiss(handleStopRuntime)}
      onOpenTerminal={() => handleActionAndDismiss(handleOpenTerminal)}
      onSwitchCli={() => handleActionAndDismiss(handleSwitchCli)}
      onSelectAiRuntimeProfile={(profileId) => handleActionAndDismiss(() => handleSelectAiRuntimeProfile(profileId))}
      onUseAiRuntimeProfile={(profileId) => handleActionAndDismiss(() => handleUseAiRuntimeProfileOnce(profileId))}
      onSwitchAndUseAiRuntimeProfile={(profileId) => handleActionAndDismiss(() => handleSwitchAndUseAiRuntimeProfile(profileId))}
      onStartProject={() => handleActionAndDismiss(handleStartProjectTasks)}
      onStopProject={() => handleActionAndDismiss(handleStopProjectTasks)}
      aiCommitStatus={aiCommitStatus}
      onOpenFolder={() => handleActionAndDismiss(() => window.electronAPI.openFolder(project.path))}
      onOpenPathTerminal={() => handleActionAndDismiss(() => window.electronAPI.openPathTerminal(project.path))}
      onOpenVsCode={() => handleActionAndDismiss(() => window.electronAPI.openInVsCode(project.path))}
      onTogglePin={() => handleActionAndDismiss(() => togglePin(project.id))}
      onEditMetadata={() => {
        onEditMetadata(project.id)
        onActionComplete()
      }}
      onOpenRunTasks={onOpenRunConfig}
      onOpenPane={(pane) => {
        updateLastOpened(project.id)
        navigate(`/project/${project.id}/${pane}`)
        onActionComplete()
      }}
      info={info}
    />
  )
})
