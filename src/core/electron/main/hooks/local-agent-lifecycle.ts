import type { LocalAgentLifecycleHookEvent } from '../../../shared/localAgent/types'
import type { AgentHookCanonicalEvent } from '../../../shared/types'

export type LocalAgentHookEmitSpec = {
  providerEvent: string
  canonicalEvent: AgentHookCanonicalEvent
  sessionId?: string
  turnId?: string
  cwd?: string
  toolName?: string
  permissionMode?: string
  raw: unknown
}

const finishedEventByStatus: Record<string, { providerEvent: string; canonicalEvent: AgentHookCanonicalEvent } | undefined> = {
  success: { providerEvent: 'Stop', canonicalEvent: 'stop' },
  failed: { providerEvent: 'StopFailure', canonicalEvent: 'stop-failure' },
  stalled: { providerEvent: 'RunStalled', canonicalEvent: 'stop-failure' },
  cancelled: { providerEvent: 'RunCancelled', canonicalEvent: 'session-end' },
  undone: { providerEvent: 'RunUndone', canonicalEvent: 'session-end' },
}

/** 内置 Agent 生命周期事件 → Hook 网关事件规格；未知终态（如 queued/running）不产出事件。 */
export function mapLocalAgentLifecycleEvent(event: LocalAgentLifecycleHookEvent): LocalAgentHookEmitSpec | null {
  if (event.kind === 'run-finished') {
    const mapped = finishedEventByStatus[event.status]
    if (!mapped) return null
    return {
      ...mapped,
      ...(event.threadId ? { sessionId: event.threadId } : {}),
      turnId: event.runId,
      cwd: event.projectPath,
      raw: { projectId: event.projectId, runId: event.runId, status: event.status, error: event.error ?? null },
    }
  }

  const { approval } = event
  const sessionId = approval.context?.threadId ?? undefined
  const turnId = approval.context?.runId ?? approval.id
  if (event.kind === 'ask-user') {
    return {
      providerEvent: 'AskUser',
      canonicalEvent: 'question',
      ...(sessionId ? { sessionId } : {}),
      turnId,
      cwd: event.projectPath,
      toolName: 'ask_user',
      raw: { projectId: event.projectId, approvalId: approval.id, questions: approval.questions ?? [] },
    }
  }
  return {
    providerEvent: 'PermissionRequest',
    canonicalEvent: 'permission-request',
    ...(sessionId ? { sessionId } : {}),
    turnId,
    cwd: event.projectPath,
    toolName: approval.kind,
    ...(approval.danger ? { permissionMode: 'danger' } : {}),
    raw: { projectId: event.projectId, approvalId: approval.id, kind: approval.kind, command: approval.command },
  }
}
