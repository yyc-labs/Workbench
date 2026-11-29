/**
 * Provider management contract (plan 20 stage 8 admin UI).
 * The renderer never sees disk paths — main resolves everything from userData.
 */

export interface AgentHistoryProviderInfo {
  id: string
  name: string
  builtin: boolean
  enabled: boolean
  /** Provider file name for dynamic providers (null for built-ins). */
  file: string | null
  /** Validation error when the provider JSON was rejected; provider stays inactive. */
  invalidReason: string | null
  resumeSupported: boolean
  /** 是否有可自动拉起的命令行入口；false = 仅桌面端，转交只能手动加载。 */
  launchSupported: boolean
  /** 该 agent 是否有已知的免确认（自动批准）拉起参数。 */
  autoApproveSupported: boolean
}

export type AgentHistoryProviderAdminResult = { ok: true; providers: AgentHistoryProviderInfo[] } | { ok: false; reason: string }
