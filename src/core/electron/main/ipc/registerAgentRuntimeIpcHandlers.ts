import { ipcMain } from 'electron'
import type { AgentHostBackupListQuery, AgentRuntimeDebugQuery, AgentRuntimeElicitationResponse, AgentRuntimeListQuery } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentPromptInput, AgentSessionRef } from '../../../shared/agentRuntime/types'
import type { LocalAgentCommandRule } from '../../../shared/localAgent/commandRules'
import type { AgentRuntimeAcpAgentConfig } from '../../../shared/types'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

/**
 * Agent Runtime IPC 入口（docs/reference/agent-runtime-architecture.md §13.6）。
 *
 * handler 只做参数收口与转发：能力门控、排队、落盘、审批全部在 AgentRuntimeService 内。
 * 事件不走 invoke：service 通过 emit 回调把快照/事件广播到所有窗口的 AGENT_RUNTIME_EVENT。
 */
export function registerAgentRuntimeIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  const service = deps.agentRuntimeService
  ipcMain.handle(IPC.AGENT_RUNTIME_LIST_AGENTS, (_event, force?: boolean) => service.listAgents(Boolean(force)))
  ipcMain.handle(IPC.AGENT_RUNTIME_LIST_SESSIONS, (_event, query: AgentRuntimeListQuery) => service.listSessions({ ...query, limit: query?.limit ?? 50 }))
  ipcMain.handle(IPC.AGENT_RUNTIME_LIST_REMOTE_SESSIONS, (_event, agentId: string, projectId: string | null) => service.listRemoteSessions(agentId, projectId ?? null))
  ipcMain.handle(IPC.AGENT_RUNTIME_GET_SNAPSHOT, (_event, ref: AgentSessionRef) => service.getSnapshot(ref))
  ipcMain.handle(IPC.AGENT_RUNTIME_HISTORY, (_event, ref: AgentSessionRef, afterSeq?: number) => service.getHistory(ref, typeof afterSeq === 'number' ? afterSeq : 0))
  ipcMain.handle(IPC.AGENT_RUNTIME_CREATE_SESSION, (_event, input: Parameters<typeof service.createSession>[0]) => service.createSession(input))
  ipcMain.handle(IPC.AGENT_RUNTIME_LOAD_SESSION, (_event, ref: AgentSessionRef, options?: { title?: string }) => service.loadSession(ref, options ?? {}))
  ipcMain.handle(IPC.AGENT_RUNTIME_WARM, (_event, agentId: string, projectId: string | null) => service.warmConnection(agentId, projectId ?? null))
  ipcMain.handle(IPC.AGENT_RUNTIME_CONNECTIONS, () => service.listConnections())
  ipcMain.handle(IPC.AGENT_RUNTIME_STOP_CONNECTION, (_event, connectionId: string) => service.stopConnection(connectionId))
  ipcMain.handle(IPC.AGENT_RUNTIME_SEND, (_event, ref: AgentSessionRef, input: AgentPromptInput) => service.sendPrompt(ref, input))
  ipcMain.handle(IPC.AGENT_RUNTIME_CANCEL, (_event, ref: AgentSessionRef) => service.cancel(ref))
  ipcMain.handle(IPC.AGENT_RUNTIME_REMOVE_QUEUED, (_event, ref: AgentSessionRef, operationId: string) => service.removeQueued(ref, operationId))
  ipcMain.handle(IPC.AGENT_RUNTIME_PROMOTE_QUEUED, (_event, ref: AgentSessionRef, operationId: string) => service.promoteQueued(ref, operationId))
  ipcMain.handle(IPC.AGENT_RUNTIME_REORDER_QUEUED, (_event, ref: AgentSessionRef, operationId: string, targetOperationId: string | null) => service.reorderQueued(ref, operationId, targetOperationId))
  ipcMain.handle(IPC.AGENT_RUNTIME_RETRY_QUEUED, (_event, ref: AgentSessionRef, operationId: string) => service.retryQueued(ref, operationId))
  ipcMain.handle(IPC.AGENT_RUNTIME_INJECT_QUEUED, (_event, ref: AgentSessionRef, operationId: string) => service.injectQueued(ref, operationId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_QUEUE, (_event, projectId: string) => service.listNativeQueue(projectId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_RUNS, (_event, projectId?: string) => service.nativeListRuns(projectId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_UNDO_RUN, (_event, projectId: string, threadId: string, runId: string) => service.nativeUndoRun(projectId, threadId, runId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_COMPRESS, (_event, projectId: string, threadId: string) => service.nativeCompressContext(projectId, threadId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_PROMPT_STATUS, (_event, projectId: string, threadId: string) => service.nativeThreadPromptStatus(projectId, threadId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_RUN_CONTEXT, (_event, projectId: string, runId: string) => service.nativeRunContext(projectId, runId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_CHANGE_DIFF, (_event, projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number) => service.nativeChangeDiff(projectId, firstRunId, firstSeq, lastRunId, lastSeq))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_CHECKPOINT_PREVIEW, (_event, projectId: string, runId: string) => service.nativePreviewCheckpoint(projectId, runId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_CHECKPOINT_RESTORE, (_event, projectId: string, runId: string, paths: string[], removeUntracked: string[]) => service.nativeRestoreCheckpoint(projectId, runId, paths, removeUntracked))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_COMMAND_RULES, (_event, projectId: string) => service.nativeListCommandRules(projectId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_ADD_COMMAND_RULES, (_event, projectId: string, rules: LocalAgentCommandRule[]) => service.nativeAddCommandRules(projectId, rules))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_REMOVE_COMMAND_RULE, (_event, projectId: string, pattern: string) => service.nativeRemoveCommandRule(projectId, pattern))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_STORAGE_PATHS, (_event, projectId: string, threadId: string | null) => service.nativeStoragePaths(projectId, threadId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_DELETE_THREAD, (_event, projectId: string, threadId: string) => service.nativeDeleteThread(projectId, threadId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_DELETE_RUN, (_event, projectId: string, runId: string) => service.nativeDeleteRun(projectId, runId))
  ipcMain.handle(IPC.AGENT_RUNTIME_NATIVE_SUBAGENT_TRANSCRIPT, (_event, filePath: string) => service.nativeSubagentTranscript(filePath))
  ipcMain.handle(IPC.AGENT_RUNTIME_RESOLVE_UNKNOWN, (_event, ref: AgentSessionRef, operationId: string) => service.resolveDeliveryUnknown(ref, operationId))
  ipcMain.handle(IPC.AGENT_RUNTIME_ARCHIVE, (_event, ref: AgentSessionRef, archived: boolean) => service.archive(ref, archived))
  ipcMain.handle(IPC.AGENT_RUNTIME_RENAME, (_event, ref: AgentSessionRef, title: string) => service.rename(ref, title))
  ipcMain.handle(IPC.AGENT_RUNTIME_SET_MODE, (_event, ref: AgentSessionRef, modeId: string) => service.setMode(ref, modeId))
  ipcMain.handle(IPC.AGENT_RUNTIME_SET_MODEL, (_event, ref: AgentSessionRef, modelId: string) => service.setModel(ref, modelId))
  ipcMain.handle(IPC.AGENT_RUNTIME_SET_CONFIG, (_event, ref: AgentSessionRef, optionId: string, value: unknown) => service.setConfigOption(ref, optionId, value))
  // 新对话首连前改模式/模型：只写偏好，不建会话（发送时才真正连接）。
  ipcMain.handle(IPC.AGENT_RUNTIME_SET_PREFERENCE, (_event, agentId: string, preference: { modeId?: string; modelId?: string }) => service.setAgentPreference(agentId, preference ?? {}))
  ipcMain.handle(IPC.AGENT_RUNTIME_AUTHENTICATE, (_event, agentId: string, projectId: string | null, methodId: string) => service.authenticate(agentId, projectId ?? null, methodId))
  ipcMain.handle(IPC.AGENT_RUNTIME_RESPOND_ELICITATION, (_event, input: AgentRuntimeElicitationResponse) => service.respondElicitation(input))
  ipcMain.handle(IPC.AGENT_RUNTIME_DEBUG, (_event, query: AgentRuntimeDebugQuery) => service.debugSnapshot(query ?? {}))
  ipcMain.handle(IPC.AGENT_RUNTIME_HOST_BACKUPS, (_event, query: AgentHostBackupListQuery) => service.listHostBackups(query ?? {}))
  ipcMain.handle(IPC.AGENT_RUNTIME_HOST_BACKUP_RESTORE, (_event, id: string) => service.restoreHostBackup(id))
  ipcMain.handle(IPC.AGENT_RUNTIME_EXTERNAL_CHANGES, (_event, ref: AgentSessionRef) => service.externalSessionChanges(ref))
  ipcMain.handle(IPC.AGENT_RUNTIME_EXTERNAL_CHANGE_DIFF, (_event, ref: AgentSessionRef, filePath: string, kind: 'create' | 'overwrite' | 'delete') => service.externalChangeDiff(ref, filePath, kind === 'create' || kind === 'delete' ? kind : 'overwrite'))
  // 自定义 ACP Agent 文件：设置页读写 agent_servers.json；手改文件由主进程监听并广播。
  ipcMain.handle(IPC.AGENT_RUNTIME_CUSTOM_AGENTS_GET, () => deps.customAcpAgentsStore.snapshot())
  ipcMain.handle(IPC.AGENT_RUNTIME_CUSTOM_AGENTS_SAVE, (_event, agents: AgentRuntimeAcpAgentConfig[]) => deps.customAcpAgentsStore.save(Array.isArray(agents) ? agents : []))
}
