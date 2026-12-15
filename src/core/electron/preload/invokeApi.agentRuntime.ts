import { ipcRenderer } from 'electron'
import type {
  AgentHostBackupListQuery,
  AgentHostBackupRecord,
  AgentHostBackupRestoreResult,
  AgentNativeQueueItem,
  AgentRuntimeAgentInfo,
  AgentRuntimeConnectionInfo,
  AgentRuntimeCreateSessionRequest,
  AgentRuntimeCustomAgentsSnapshot,
  AgentRuntimeDebugQuery,
  AgentRuntimeDebugSnapshot,
  AgentRuntimeElicitationResponse,
  AgentRuntimeHistoryResult,
  AgentRuntimeListQuery,
  AgentRuntimeSessionList,
} from '../../shared/agentRuntime/runtimeApi'
import type { AgentAuthResult, AgentPromptInput, AgentPromptResult, AgentSessionRef, AgentThreadSnapshot } from '../../shared/agentRuntime/types'
import type { LocalAgentCommandRule } from '../../shared/localAgent/commandRules'
import type {
  LocalAgentChangeDiffResult,
  LocalAgentCheckpointPreview,
  LocalAgentCheckpointRestoreResult,
  LocalAgentCompressResult,
  LocalAgentDeleteRunResult,
  LocalAgentDeleteThreadResult,
  LocalAgentRunChange,
  LocalAgentRunContextView,
  LocalAgentRunSummary,
  LocalAgentStoragePaths,
  LocalAgentSubagentTranscript,
  LocalAgentThreadPromptStatus,
  LocalAgentUndoResult,
} from '../../shared/localAgent/types'
import { IPC } from '../main/ipc'

export function createAgentRuntimeInvokeApi() {
  return {
    listAgentRuntimeAgents: (force?: boolean) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_LIST_AGENTS, force) as Promise<AgentRuntimeAgentInfo[]>,

    getAgentRuntimeCustomAgents: () => ipcRenderer.invoke(IPC.AGENT_RUNTIME_CUSTOM_AGENTS_GET) as Promise<AgentRuntimeCustomAgentsSnapshot>,

    saveAgentRuntimeCustomAgents: (agents: import('../../shared/types').AgentRuntimeAcpAgentConfig[]) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_CUSTOM_AGENTS_SAVE, agents) as Promise<AgentRuntimeCustomAgentsSnapshot>,

    listAgentRuntimeSessions: (query: AgentRuntimeListQuery) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_LIST_SESSIONS, query) as Promise<AgentRuntimeSessionList>,

    listAgentRuntimeRemoteSessions: (agentId: string, projectId: string | null) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_LIST_REMOTE_SESSIONS, agentId, projectId) as Promise<import('../../shared/agentRuntime/types').AgentSessionMeta[]>,

    getAgentRuntimeSnapshot: (ref: AgentSessionRef) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_GET_SNAPSHOT, ref) as Promise<AgentThreadSnapshot | null>,

    getAgentRuntimeHistory: (ref: AgentSessionRef, afterSeq?: number) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_HISTORY, ref, afterSeq) as Promise<AgentRuntimeHistoryResult>,

    createAgentRuntimeSession: (input: AgentRuntimeCreateSessionRequest) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_CREATE_SESSION, input) as Promise<AgentThreadSnapshot>,

    loadAgentRuntimeSession: (ref: AgentSessionRef, options?: { title?: string }) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_LOAD_SESSION, ref, options) as Promise<AgentThreadSnapshot>,

    warmAgentRuntimeConnection: (agentId: string, projectId: string | null) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_WARM, agentId, projectId) as Promise<boolean>,

    listAgentRuntimeConnections: () => ipcRenderer.invoke(IPC.AGENT_RUNTIME_CONNECTIONS) as Promise<AgentRuntimeConnectionInfo[]>,

    stopAgentRuntimeConnection: (connectionId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_STOP_CONNECTION, connectionId) as Promise<boolean>,

    sendAgentRuntimePrompt: (ref: AgentSessionRef, input: AgentPromptInput) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_SEND, ref, input) as Promise<AgentPromptResult>,

    cancelAgentRuntimeTurn: (ref: AgentSessionRef) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_CANCEL, ref) as Promise<void>,

    removeAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_REMOVE_QUEUED, ref, operationId) as Promise<boolean>,

    promoteAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_PROMOTE_QUEUED, ref, operationId) as Promise<boolean>,

    reorderAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string, targetOperationId: string | null) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_REORDER_QUEUED, ref, operationId, targetOperationId) as Promise<boolean>,

    retryAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_RETRY_QUEUED, ref, operationId) as Promise<boolean>,

    injectAgentRuntimeQueued: (ref: AgentSessionRef, operationId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_INJECT_QUEUED, ref, operationId) as Promise<AgentPromptResult>,

    listAgentRuntimeNativeQueue: (projectId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_QUEUE, projectId) as Promise<AgentNativeQueueItem[]>,

    listAgentRuntimeNativeRuns: (projectId?: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_RUNS, projectId) as Promise<LocalAgentRunSummary[]>,

    undoAgentRuntimeNativeRun: (projectId: string, threadId: string, runId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_UNDO_RUN, projectId, threadId, runId) as Promise<LocalAgentUndoResult>,

    compressAgentRuntimeNativeContext: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_COMPRESS, projectId, threadId) as Promise<LocalAgentCompressResult>,

    getAgentRuntimeNativePromptStatus: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_PROMPT_STATUS, projectId, threadId) as Promise<LocalAgentThreadPromptStatus>,

    getAgentRuntimeNativeRunContext: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_RUN_CONTEXT, projectId, runId) as Promise<LocalAgentRunContextView>,

    getAgentRuntimeNativeChangeDiff: (projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_CHANGE_DIFF, projectId, firstRunId, firstSeq, lastRunId, lastSeq) as Promise<LocalAgentChangeDiffResult>,

    previewAgentRuntimeNativeCheckpoint: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_CHECKPOINT_PREVIEW, projectId, runId) as Promise<LocalAgentCheckpointPreview>,

    restoreAgentRuntimeNativeCheckpoint: (projectId: string, runId: string, paths: string[], removeUntracked: string[]) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_CHECKPOINT_RESTORE, projectId, runId, paths, removeUntracked) as Promise<LocalAgentCheckpointRestoreResult>,

    listAgentRuntimeNativeCommandRules: (projectId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_COMMAND_RULES, projectId) as Promise<{ rules: LocalAgentCommandRule[]; file: string }>,

    addAgentRuntimeNativeCommandRules: (projectId: string, rules: LocalAgentCommandRule[]) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_ADD_COMMAND_RULES, projectId, rules) as Promise<LocalAgentCommandRule[]>,

    removeAgentRuntimeNativeCommandRule: (projectId: string, pattern: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_REMOVE_COMMAND_RULE, projectId, pattern) as Promise<LocalAgentCommandRule[]>,

    getAgentRuntimeNativeStoragePaths: (projectId: string, threadId: string | null) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_STORAGE_PATHS, projectId, threadId) as Promise<LocalAgentStoragePaths>,

    deleteAgentRuntimeNativeThread: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_DELETE_THREAD, projectId, threadId) as Promise<LocalAgentDeleteThreadResult>,

    deleteAgentRuntimeNativeRun: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_DELETE_RUN, projectId, runId) as Promise<LocalAgentDeleteRunResult>,

    readAgentRuntimeNativeSubagentTranscript: (filePath: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_NATIVE_SUBAGENT_TRANSCRIPT, filePath) as Promise<LocalAgentSubagentTranscript | null>,

    resolveAgentRuntimeUnknown: (ref: AgentSessionRef, operationId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_RESOLVE_UNKNOWN, ref, operationId) as Promise<void>,

    archiveAgentRuntimeSession: (ref: AgentSessionRef, archived: boolean) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_ARCHIVE, ref, archived) as Promise<void>,

    renameAgentRuntimeSession: (ref: AgentSessionRef, title: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_RENAME, ref, title) as Promise<void>,

    setAgentRuntimeMode: (ref: AgentSessionRef, modeId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_SET_MODE, ref, modeId) as Promise<void>,

    setAgentRuntimeModel: (ref: AgentSessionRef, modelId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_SET_MODEL, ref, modelId) as Promise<void>,

    setAgentRuntimeConfigOption: (ref: AgentSessionRef, optionId: string, value: unknown) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_SET_CONFIG, ref, optionId, value) as Promise<void>,

    /** 新对话首连前的模式/模型选择：只落偏好，发送建会话时套用。 */
    setAgentRuntimePreference: (agentId: string, preference: { modeId?: string; modelId?: string }) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_SET_PREFERENCE, agentId, preference) as Promise<void>,

    authenticateAgentRuntime: (agentId: string, projectId: string | null, methodId: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_AUTHENTICATE, agentId, projectId, methodId) as Promise<AgentAuthResult>,

    respondAgentRuntimeElicitation: (input: AgentRuntimeElicitationResponse) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_RESPOND_ELICITATION, input) as Promise<unknown>,

    getAgentRuntimeDebug: (query: AgentRuntimeDebugQuery) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_DEBUG, query) as Promise<AgentRuntimeDebugSnapshot>,

    listAgentRuntimeHostBackups: (query: AgentHostBackupListQuery) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_HOST_BACKUPS, query) as Promise<AgentHostBackupRecord[]>,

    restoreAgentRuntimeHostBackup: (id: string) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_HOST_BACKUP_RESTORE, id) as Promise<AgentHostBackupRestoreResult>,

    listAgentRuntimeExternalChanges: (ref: AgentSessionRef) => ipcRenderer.invoke(IPC.AGENT_RUNTIME_EXTERNAL_CHANGES, ref) as Promise<LocalAgentRunChange[]>,

    getAgentRuntimeExternalChangeDiff: (ref: AgentSessionRef, filePath: string, kind: 'create' | 'overwrite' | 'delete') => ipcRenderer.invoke(IPC.AGENT_RUNTIME_EXTERNAL_CHANGE_DIFF, ref, filePath, kind) as Promise<LocalAgentChangeDiffResult>,
  }
}
