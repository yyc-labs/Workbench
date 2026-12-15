/**
 * 远程网关对 Agent Runtime 的最小依赖面（docs/reference/agent-runtime-architecture.md §13.7）。
 *
 * 网关只拿得到会话动作，拿不到 Connection / Adapter / 事件存储：
 * 远程层的权限与幂等由路由控制，协议细节仍留在 AgentRuntimeService。
 */
import type { AgentRuntimeAgentInfo, AgentRuntimeBroadcast, AgentRuntimeHistoryResult, AgentRuntimeListQuery, AgentRuntimeSessionList } from '../../../../shared/agentRuntime/runtimeApi'
import type { AgentPromptInput, AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot } from '../../../../shared/agentRuntime/types'

export interface RemoteAgentRuntimePort {
  /** ACP / native / transcript 探测结果：手机新建会话前选择目标 Agent。 */
  listAgents(force?: boolean): Promise<AgentRuntimeAgentInfo[]>
  createSession(input: { agentId: string; projectId: string | null; title?: string; cwd?: string; modelId?: string }): Promise<AgentThreadSnapshot>
  listSessions(query: AgentRuntimeListQuery): Promise<AgentRuntimeSessionList>
  listRemoteSessions(agentId: string, projectId: string | null): Promise<AgentSessionMeta[]>
  getSnapshot(ref: AgentSessionRef): Promise<AgentThreadSnapshot | null>
  getHistory(ref: AgentSessionRef, afterSeq?: number): Promise<AgentRuntimeHistoryResult>
  sendPrompt(ref: AgentSessionRef, input: AgentPromptInput): Promise<{ mode: 'sent' | 'steer' | 'queued'; operationId: string; duplicate?: boolean }>
  cancel(ref: AgentSessionRef): Promise<void>
  removeQueued(ref: AgentSessionRef, operationId: string): Promise<boolean>
  resolveDeliveryUnknown(ref: AgentSessionRef, operationId: string): Promise<void>
  setMode(ref: AgentSessionRef, modeId: string): Promise<void>
  setModel(ref: AgentSessionRef, modelId: string): Promise<void>
  setConfigOption(ref: AgentSessionRef, optionId: string, value: unknown): Promise<void>
  archive(ref: AgentSessionRef, archived: boolean): Promise<void>
  rename(ref: AgentSessionRef, title: string): Promise<void>
  hasSession(ref: AgentSessionRef): boolean
}

export type RemoteAgentRuntimeBroadcast = AgentRuntimeBroadcast
