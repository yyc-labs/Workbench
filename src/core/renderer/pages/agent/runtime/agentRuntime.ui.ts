import type { AgentRuntimeBadgeKind } from '../../../../shared/agentRuntime/runtimeUi'

/** 会话徽标样式：只读四维状态，不做业务判断。 */
export const RUNTIME_BADGE_CLASS: Record<AgentRuntimeBadgeKind, string> = {
  running: 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]',
  queued: 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]',
  'waiting-approval': 'bg-[color:var(--color-warning)]/12 text-[color:var(--color-warning)]',
  failed: 'bg-[color:var(--color-destructive)]/12 text-[color:var(--color-destructive)]',
  disconnected: 'bg-[color:var(--color-warning)]/12 text-[color:var(--color-warning)]',
  'auth-required': 'bg-[color:var(--color-warning)]/12 text-[color:var(--color-warning)]',
  archived: 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]',
  readonly: 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]',
}

export const RUNTIME_BADGE_KEY: Record<AgentRuntimeBadgeKind, string> = {
  running: 'agentRuntime.badges.running',
  queued: 'agentRuntime.badges.queued',
  'waiting-approval': 'agentRuntime.badges.waitingApproval',
  failed: 'agentRuntime.badges.failed',
  disconnected: 'agentRuntime.badges.disconnected',
  'auth-required': 'agentRuntime.badges.authRequired',
  archived: 'agentRuntime.badges.archived',
  readonly: 'agentRuntime.badges.readonly',
}

export const RUNTIME_SOURCE_KEY: Record<string, string> = {
  acp: 'agentRuntime.sources.acp',
  native: 'agentRuntime.sources.native',
  transcript: 'agentRuntime.sources.transcript',
}

export function formatRuntimeTime(at: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(at))
  } catch {
    return new Date(at).toLocaleString()
  }
}

export function formatRuntimeBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
