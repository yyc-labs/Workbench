import { ipcRenderer } from 'electron'
import type { LocalAgentCommandRule } from '../../shared/localAgent/commandRules'
import type {
  LocalAgentArchivedThread,
  LocalAgentChatMessage,
  LocalAgentConfig,
  LocalAgentImportResult,
  LocalAgentImportSource,
  LocalAgentPendingSendSnapshot,
  LocalAgentRunContextView,
  LocalAgentRunDetail,
  LocalAgentRunSummary,
  LocalAgentStartRunRequest,
  LocalAgentStartRunResult,
  LocalAgentStorageCleanupResult,
  LocalAgentStorageCompactResult,
  LocalAgentStorageInfo,
  LocalAgentStoragePaths,
  LocalAgentStorageRelocationResult,
  LocalAgentStorageUsage,
  LocalAgentUndoResult,
} from '../../shared/localAgent/types'
import { IPC } from '../main/ipc'

export function createLocalAgentInvokeApi() {
  return {
    getLocalAgentConfig: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_CONFIG) as Promise<LocalAgentConfig>,

    saveLocalAgentConfig: (config: LocalAgentConfig) => ipcRenderer.invoke(IPC.LOCAL_AGENT_SAVE_CONFIG, config) as Promise<LocalAgentConfig>,

    importLocalAgentModels: (source: LocalAgentImportSource) => ipcRenderer.invoke(IPC.LOCAL_AGENT_IMPORT_MODELS, source) as Promise<LocalAgentImportResult>,

    listLocalAgentRuns: (projectId?: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_LIST_RUNS, projectId) as Promise<LocalAgentRunSummary[]>,

    getLocalAgentThread: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_THREAD, projectId, threadId) as Promise<LocalAgentRunDetail[]>,
    renameLocalAgentThread: (projectId: string, threadId: string, title: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_RENAME_THREAD, projectId, threadId, title) as Promise<{ ok: boolean; error?: string }>,

    listLocalAgentArchivedThreads: (projectId?: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_LIST_ARCHIVED_THREADS, projectId) as Promise<LocalAgentArchivedThread[]>,
    setLocalAgentThreadArchived: (projectId: string, threadId: string, archived: boolean) => ipcRenderer.invoke(IPC.LOCAL_AGENT_SET_THREAD_ARCHIVED, projectId, threadId, archived) as Promise<{ ok: boolean; error?: string }>,

    deleteLocalAgentThread: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_DELETE_THREAD, projectId, threadId) as Promise<import('../../shared/localAgent/types').LocalAgentDeleteThreadResult>,
    deleteLocalAgentRun: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_DELETE_RUN, projectId, runId) as Promise<import('../../shared/localAgent/types').LocalAgentDeleteRunResult>,

    getLocalAgentRunContext: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_RUN_CONTEXT, projectId, runId) as Promise<LocalAgentRunContextView>,

    getLocalAgentStoragePaths: (projectId: string, threadId: string | null) => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_PATHS, projectId, threadId) as Promise<LocalAgentStoragePaths>,
    getLocalAgentStorageInfo: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_INFO) as Promise<LocalAgentStorageInfo>,
    relocateLocalAgentStorage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_RELOCATE) as Promise<LocalAgentStorageRelocationResult>,
    clearLocalAgentLegacyStorage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_CLEAR_LEGACY) as Promise<LocalAgentStorageCleanupResult>,
    getLocalAgentStorageUsage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_USAGE) as Promise<LocalAgentStorageUsage>,
    compactLocalAgentStorage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_COMPACT) as Promise<LocalAgentStorageCompactResult>,

    getLocalAgentThreadPromptStatus: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_THREAD_PROMPT_STATUS, projectId, threadId) as Promise<import('../../shared/localAgent/types').LocalAgentThreadPromptStatus>,

    readLocalAgentSubagentTranscript: (filePath: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_SUBAGENT_TRANSCRIPT, filePath) as Promise<import('../../shared/localAgent/types').LocalAgentSubagentTranscript | null>,

    startLocalAgentRun: (request: LocalAgentStartRunRequest) => ipcRenderer.invoke(IPC.LOCAL_AGENT_START_RUN, request) as Promise<LocalAgentStartRunResult>,

    cancelLocalAgentRun: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_CANCEL_RUN, projectId, runId) as Promise<boolean>,

    steerLocalAgentRun: (projectId: string, runId: string, input: import('../../shared/localAgent/types').LocalAgentSteerInput) => ipcRenderer.invoke(IPC.LOCAL_AGENT_STEER_RUN, projectId, runId, input) as Promise<import('../../shared/localAgent/types').LocalAgentSteerResult>,

    listLocalAgentQueued: (projectId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_LIST_QUEUED, projectId) as Promise<string[]>,

    removeLocalAgentQueued: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_REMOVE_QUEUED, projectId, runId) as Promise<{ ok: boolean; reason?: string }>,

    promoteLocalAgentQueued: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_PROMOTE_QUEUED, projectId, runId) as Promise<{ ok: boolean; reason?: string }>,

    reportLocalAgentPendingSendQueue: (snapshot: LocalAgentPendingSendSnapshot) => ipcRenderer.invoke(IPC.LOCAL_AGENT_REPORT_PENDING_SEND, snapshot) as Promise<boolean>,

    listLocalAgentCommandRules: (projectId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_LIST_COMMAND_RULES, projectId) as Promise<{ rules: LocalAgentCommandRule[]; file: string }>,

    addLocalAgentCommandRules: (projectId: string, rules: LocalAgentCommandRule[]) => ipcRenderer.invoke(IPC.LOCAL_AGENT_ADD_COMMAND_RULES, projectId, rules) as Promise<LocalAgentCommandRule[]>,

    removeLocalAgentCommandRule: (projectId: string, pattern: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_REMOVE_COMMAND_RULE, projectId, pattern) as Promise<LocalAgentCommandRule[]>,

    compressLocalAgentContext: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_COMPRESS_CONTEXT, projectId, threadId) as Promise<import('../../shared/localAgent/types').LocalAgentCompressResult>,

    undoLocalAgentRun: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_UNDO_RUN, projectId, runId) as Promise<LocalAgentUndoResult>,

    getLocalAgentChangeDiff: (projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number) => ipcRenderer.invoke(IPC.LOCAL_AGENT_CHANGE_DIFF, projectId, firstRunId, firstSeq, lastRunId, lastSeq) as Promise<import('../../shared/localAgent/types').LocalAgentChangeDiffResult>,

    previewLocalAgentCheckpoint: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_CHECKPOINT_PREVIEW, projectId, runId) as Promise<import('../../shared/localAgent/types').LocalAgentCheckpointPreview>,

    restoreLocalAgentCheckpoint: (projectId: string, runId: string, paths: string[], removeUntracked: string[]) => ipcRenderer.invoke(IPC.LOCAL_AGENT_CHECKPOINT_RESTORE, projectId, runId, paths, removeUntracked) as Promise<import('../../shared/localAgent/types').LocalAgentCheckpointRestoreResult>,
  }
}
