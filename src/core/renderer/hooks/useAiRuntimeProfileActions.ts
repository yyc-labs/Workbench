import { useCallback, useMemo } from 'react'
import { defaultAiRuntimeProfiles, getAiRuntimeProfileCli, getAiRuntimeProfileLabel, resolveAiRuntimeProfile, resolveProjectAiRuntimeProfileId } from '../../shared/aiRuntimeProfiles'
import type { CliTool, ProjectInfo } from '../../shared/types'
import { useAppStore } from '../stores/appStore'

export type AiRuntimeProfileProject = Pick<ProjectInfo, 'id'> & {
  aiRuntimeProfileId?: string
  cli?: CliTool
}

/**
 * 项目 AI 运行配置档的统一入口：默认/当前配置档解析、下拉选择、本次使用、
 * 使用并切换、循环切换并使用都收在这里，项目卡、详情页、会话页、Agent 页共用。
 *
 * 「默认」选项统一用空串表示（ProjectCard 下拉与 CardContextMenu 一致）：
 * 选择它表示跟随全局默认配置档，只有在真正启动时才解析成具体 id。
 */
export function useAiRuntimeProfileActions(project?: AiRuntimeProfileProject) {
  const startRuntime = useAppStore((s) => s.startRuntime)
  const setProjectCli = useAppStore((s) => s.setProjectCli)
  const setProjectAiRuntimeProfile = useAppStore((s) => s.setProjectAiRuntimeProfile)
  const configuredProfiles = useAppStore((s) => s.config.aiRuntimeProfiles)
  const activeAiRuntimeProfileId = useAppStore((s) => s.config.activeAiRuntimeProfileId)

  const aiRuntimeProfiles = useMemo(() => (configuredProfiles && configuredProfiles.length > 0 ? configuredProfiles : defaultAiRuntimeProfiles()), [configuredProfiles])
  const defaultRuntimeProfile = useMemo(() => resolveAiRuntimeProfile(aiRuntimeProfiles, activeAiRuntimeProfileId), [aiRuntimeProfiles, activeAiRuntimeProfileId])
  const defaultRuntimeProfileLabel = getAiRuntimeProfileLabel(defaultRuntimeProfile)
  const defaultRuntimeProfileCli: CliTool = getAiRuntimeProfileCli(defaultRuntimeProfile)
  const currentRuntimeProfileId = project ? resolveProjectAiRuntimeProfileId(project, activeAiRuntimeProfileId) : activeAiRuntimeProfileId
  const currentRuntimeProfile = useMemo(() => resolveAiRuntimeProfile(aiRuntimeProfiles, currentRuntimeProfileId, project?.cli), [aiRuntimeProfiles, currentRuntimeProfileId, project?.cli])
  const currentRuntimeProfileLabel = getAiRuntimeProfileLabel(currentRuntimeProfile, project?.cli)
  const currentCli: CliTool = getAiRuntimeProfileCli(currentRuntimeProfile, project?.cli)
  const hasProjectAiRuntimeOverride = Boolean(project?.aiRuntimeProfileId?.trim() || project?.cli)
  const projectId = project?.id

  const resolveRuntimeProfileId = useCallback((profileId?: string) => profileId?.trim() || defaultRuntimeProfile.id, [defaultRuntimeProfile.id])

  const handleSelectAiRuntimeProfile = useCallback(
    async (profileId: string) => {
      if (!projectId) return
      await setProjectAiRuntimeProfile(projectId, profileId?.trim() ?? '')
    },
    [projectId, setProjectAiRuntimeProfile],
  )

  const handleUseAiRuntimeProfileOnce = useCallback(
    async (profileId: string) => {
      if (!projectId) return
      await startRuntime(projectId, resolveRuntimeProfileId(profileId))
    },
    [projectId, resolveRuntimeProfileId, startRuntime],
  )

  const handleSwitchAndUseAiRuntimeProfile = useCallback(
    async (profileId: string) => {
      if (!projectId) return
      await setProjectAiRuntimeProfile(projectId, profileId?.trim() ?? '')
      await startRuntime(projectId, resolveRuntimeProfileId(profileId))
    },
    [projectId, resolveRuntimeProfileId, setProjectAiRuntimeProfile, startRuntime],
  )

  const handleSwitchCli = useCallback(async () => {
    if (!projectId) return
    const currentIndex = aiRuntimeProfiles.findIndex((profile) => profile.id === currentRuntimeProfile.id)
    const nextProfile = aiRuntimeProfiles[(currentIndex + 1 + aiRuntimeProfiles.length) % aiRuntimeProfiles.length]
    if (nextProfile) {
      await setProjectAiRuntimeProfile(projectId, nextProfile.id)
      await startRuntime(projectId, nextProfile.id)
      return
    }
    await setProjectCli(projectId, currentCli === 'codex' ? 'claude' : 'codex')
    await startRuntime(projectId)
  }, [aiRuntimeProfiles, currentCli, currentRuntimeProfile.id, projectId, setProjectCli, setProjectAiRuntimeProfile, startRuntime])

  return {
    aiRuntimeProfiles,
    defaultRuntimeProfileLabel,
    defaultRuntimeProfileCli,
    currentRuntimeProfile,
    currentRuntimeProfileLabel,
    currentCli,
    hasProjectAiRuntimeOverride,
    handleSelectAiRuntimeProfile,
    handleSwitchCli,
    handleUseAiRuntimeProfileOnce,
    handleSwitchAndUseAiRuntimeProfile,
  }
}
