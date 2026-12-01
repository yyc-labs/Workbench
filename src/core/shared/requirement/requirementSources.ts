import { defaultAiRuntimeProfiles, getAiRuntimeProfileCommand } from '../aiRuntimeProfiles'
import type { AiCommitConfig, AiRuntimeProfile } from '../types'

/** 胶囊要展示的「这条通道实际会用什么」，与主进程真正取值走同一套规则。 */
export type RequirementSourceTarget = {
  configured: boolean
  /** 胶囊上的短文案：模型名或 Agent 命令。 */
  value: string
  /** 悬浮补充：profile 名、端点域名或执行模式。 */
  detail: string
}

function hostOf(baseUrl: string): string {
  const matched = /^https?:\/\/([^/]+)/i.exec(baseUrl.trim())
  return matched?.[1] ?? baseUrl.trim().replace(/^\/+/, '')
}

/** 模型通道的真实取值：active profile 优先，其次首个 profile，再退回 aiCommit 顶层字段。apiKey 只留在主进程使用。 */
export type RequirementModelCredentials = {
  apiKey: string
  baseUrl: string
  configured: boolean
  model: string
  profileName: string
}

export function resolveRequirementModelCredentials(aiCommit?: AiCommitConfig): RequirementModelCredentials {
  const profiles = Array.isArray(aiCommit?.profiles) ? aiCommit.profiles : []
  const activeProfile = profiles.find((profile) => profile.id === aiCommit?.activeProfileId) ?? profiles[0]
  const baseUrl = (activeProfile?.apiBaseUrl || aiCommit?.apiBaseUrl || '').trim().replace(/\/+$/, '')
  const model = (activeProfile?.model || aiCommit?.model || '').trim()
  return {
    apiKey: (activeProfile?.apiKey || aiCommit?.apiKey || '').trim(),
    baseUrl,
    configured: Boolean(baseUrl && model),
    model,
    profileName: (activeProfile?.name || '').trim(),
  }
}

/** 模型通道：胶囊展示用的脱敏视图。 */
export function resolveRequirementModelTarget(aiCommit?: AiCommitConfig): RequirementSourceTarget {
  const credentials = resolveRequirementModelCredentials(aiCommit)
  const profileName = credentials.profileName
  return {
    configured: credentials.configured,
    value: credentials.model,
    detail: [profileName && profileName !== credentials.model ? profileName : '', credentials.baseUrl ? hostOf(credentials.baseUrl) : ''].filter(Boolean).join(' · '),
  }
}

/** Agent 通道：按 id / command / cli / name 匹配调用方指定的 Agent 名，否则取首个可用 profile。 */ export function pickRequirementAgentProfile(profiles: AiRuntimeProfile[] | undefined, agent?: string): AiRuntimeProfile | null {
  const list = profiles && profiles.length > 0 ? profiles : defaultAiRuntimeProfiles()
  const wanted = agent?.trim().toLowerCase()
  if (wanted) {
    const matched = list.find((profile) => profile.id.toLowerCase() === wanted || profile.command?.trim().toLowerCase() === wanted || profile.cli?.toLowerCase() === wanted || profile.name.trim().toLowerCase() === wanted)
    if (matched) return matched
  }
  return list[0] ?? null
}

/** 手动通道：不调任何模型，主进程直接用文本规则猜元信息，字段留给用户填。 */
export function resolveRequirementManualTarget(): RequirementSourceTarget {
  return { configured: true, value: 'manual', detail: '' }
}

export function resolveRequirementCliTarget(profiles: AiRuntimeProfile[] | undefined, agent?: string): RequirementSourceTarget {
  const profile = pickRequirementAgentProfile(profiles, agent)
  const command = profile ? getAiRuntimeProfileCommand(profile) : ''
  const profileName = (profile?.name || '').trim()
  const mode = profile?.mode && profile.mode !== 'inherit' ? profile.mode : ''
  return {
    configured: Boolean(profile && command),
    value: command,
    detail: [profileName && profileName.toLowerCase() !== command.toLowerCase() ? profileName : '', mode].filter(Boolean).join(' · '),
  }
}
