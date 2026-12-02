import { ipcRenderer } from 'electron'
import type { LocalAgentChatMessage, LocalAgentConfig, LocalAgentImportResult, LocalAgentImportSource, LocalAgentRunDetail, LocalAgentRunSummary, LocalAgentStartRunRequest, LocalAgentStartRunResult, LocalAgentUndoResult } from '../../shared/localAgent/types'
import { IPC } from '../main/ipc'

export function createLocalAgentInvokeApi() {
  return {
    getLocalAgentConfig: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_CONFIG) as Promise<LocalAgentConfig>,

    saveLocalAgentConfig: (config: LocalAgentConfig) => ipcRenderer.invoke(IPC.LOCAL_AGENT_SAVE_CONFIG, config) as Promise<LocalAgentConfig>,

    importLocalAgentModels: (source: LocalAgentImportSource) => ipcRenderer.invoke(IPC.LOCAL_AGENT_IMPORT_MODELS, source) as Promise<LocalAgentImportResult>,

    listLocalAgentRuns: (projectId?: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_LIST_RUNS, projectId) as Promise<LocalAgentRunSummary[]>,

    getLocalAgentThread: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_THREAD, projectId, threadId) as Promise<LocalAgentRunDetail[]>,

    getLocalAgentRunContext: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_RUN_CONTEXT, projectId, runId) as Promise<LocalAgentChatMessage[]>,

    startLocalAgentRun: (request: LocalAgentStartRunRequest) => ipcRenderer.invoke(IPC.LOCAL_AGENT_START_RUN, request) as Promise<LocalAgentStartRunResult>,

    cancelLocalAgentRun: (projectId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_CANCEL_RUN, projectId) as Promise<boolean>,

    compressLocalAgentContext: (projectId: string, threadId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_COMPRESS_CONTEXT, projectId, threadId) as Promise<import('../../shared/localAgent/types').LocalAgentCompressResult>,

    undoLocalAgentRun: (projectId: string, runId: string) => ipcRenderer.invoke(IPC.LOCAL_AGENT_UNDO_RUN, projectId, runId) as Promise<LocalAgentUndoResult>,
  }
}
