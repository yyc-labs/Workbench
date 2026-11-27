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
}

export type AgentHistoryProviderAdminResult = { ok: true; providers: AgentHistoryProviderInfo[] } | { ok: false; reason: string }
