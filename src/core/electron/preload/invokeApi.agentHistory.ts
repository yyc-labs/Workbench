import { ipcRenderer } from 'electron'
import type {
  AgentHistoryDispatchMatchResult,
  AgentHistoryListArgs,
  AgentHistoryListResult,
  AgentHistoryMessagesArgs,
  AgentHistoryMessagesResult,
  AgentHistoryResolveSessionPathArgs,
  AgentHistoryResolveSessionPathResult,
  AgentHistoryResumeResult,
  AgentHistorySearchArgs,
  AgentHistorySearchResult,
} from '../../shared/types/agentHistory'
import type { AgentHistoryHandoffCreateArgs, AgentHistoryHandoffPackageResult, AgentHistoryHandoffRecord } from '../../shared/types/agentHistoryHandoff'
import type { AgentHistoryProviderAdminResult, AgentHistoryProviderInfo } from '../../shared/types/agentHistoryProviders'
import { IPC } from '../main/ipc'

export function createAgentHistoryInvokeApi() {
  return {
    listAgentHistorySessions: (args: AgentHistoryListArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_LIST_SESSIONS, args) as Promise<AgentHistoryListResult>,
    readAgentHistoryMessages: (args: AgentHistoryMessagesArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_READ_MESSAGES, args) as Promise<AgentHistoryMessagesResult>,

    resolveAgentHistorySessionPath: (args: AgentHistoryResolveSessionPathArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_RESOLVE_SESSION_PATH, args) as Promise<AgentHistoryResolveSessionPathResult>,

    searchAgentHistory: (args: AgentHistorySearchArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_SEARCH, args) as Promise<AgentHistorySearchResult>,

    resumeAgentHistory: (args: AgentHistoryResolveSessionPathArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_RESUME, args) as Promise<AgentHistoryResumeResult>,

    createAgentHistoryHandoff: (args: AgentHistoryHandoffCreateArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_HANDOFF_CREATE, args) as Promise<{ ok: true; record: AgentHistoryHandoffRecord } | { ok: false; reason: string }>,
    listAgentHistoryHandoffs: () => ipcRenderer.invoke(IPC.AGENT_HISTORY_HANDOFF_LIST) as Promise<AgentHistoryHandoffRecord[]>,
    confirmAgentHistoryHandoff: (args: { id: string; loaded: boolean }) => ipcRenderer.invoke(IPC.AGENT_HISTORY_HANDOFF_CONFIRM, args) as Promise<AgentHistoryHandoffRecord | null>,
    readAgentHistoryHandoffPackage: (args: { id: string }) => ipcRenderer.invoke(IPC.AGENT_HISTORY_HANDOFF_READ_PACKAGE, args) as Promise<AgentHistoryHandoffPackageResult>,

    matchAgentHistoryDispatch: (args: { projectId: string; dispatchId: string }) => ipcRenderer.invoke(IPC.AGENT_HISTORY_MATCH_DISPATCH, args) as Promise<AgentHistoryDispatchMatchResult>,

    watchAgentHistory: (args: AgentHistoryResolveSessionPathArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_WATCH, args) as Promise<{ ok: true }>,
    unwatchAgentHistory: (args: AgentHistoryResolveSessionPathArgs) => ipcRenderer.invoke(IPC.AGENT_HISTORY_UNWATCH, args) as Promise<{ ok: true }>,

    listAgentHistoryProviders: () => ipcRenderer.invoke(IPC.AGENT_HISTORY_PROVIDERS_LIST) as Promise<AgentHistoryProviderInfo[]>,
    setAgentHistoryProviderEnabled: (args: { id: string; enabled: boolean }) => ipcRenderer.invoke(IPC.AGENT_HISTORY_PROVIDERS_SET_ENABLED, args) as Promise<AgentHistoryProviderAdminResult>,
    removeAgentHistoryProvider: (args: { id: string }) => ipcRenderer.invoke(IPC.AGENT_HISTORY_PROVIDERS_REMOVE, args) as Promise<AgentHistoryProviderAdminResult>,
    openAgentHistoryProvidersDir: () => ipcRenderer.invoke(IPC.AGENT_HISTORY_PROVIDERS_OPEN_DIR) as Promise<{ ok: boolean }>,
  }
}
