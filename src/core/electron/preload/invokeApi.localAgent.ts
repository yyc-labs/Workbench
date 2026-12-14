import { ipcRenderer } from 'electron'
import type { LocalAgentConfig, LocalAgentImportResult, LocalAgentImportSource, LocalAgentStorageCleanupResult, LocalAgentStorageCompactResult, LocalAgentStorageInfo, LocalAgentStorageRelocationResult, LocalAgentStorageUsage } from '../../shared/localAgent/types'
import { IPC } from '../main/ipc'

/** 本机 Agent 的配置 / 模型 / 存储管理：会话链路已全部迁到 agent-runtime IPC。 */
export function createLocalAgentInvokeApi() {
  return {
    getLocalAgentConfig: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_GET_CONFIG) as Promise<LocalAgentConfig>,

    saveLocalAgentConfig: (config: LocalAgentConfig) => ipcRenderer.invoke(IPC.LOCAL_AGENT_SAVE_CONFIG, config) as Promise<LocalAgentConfig>,

    importLocalAgentModels: (source: LocalAgentImportSource) => ipcRenderer.invoke(IPC.LOCAL_AGENT_IMPORT_MODELS, source) as Promise<LocalAgentImportResult>,

    getLocalAgentStorageInfo: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_INFO) as Promise<LocalAgentStorageInfo>,
    relocateLocalAgentStorage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_RELOCATE) as Promise<LocalAgentStorageRelocationResult>,
    clearLocalAgentLegacyStorage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_CLEAR_LEGACY) as Promise<LocalAgentStorageCleanupResult>,
    getLocalAgentStorageUsage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_USAGE) as Promise<LocalAgentStorageUsage>,
    compactLocalAgentStorage: () => ipcRenderer.invoke(IPC.LOCAL_AGENT_STORAGE_COMPACT) as Promise<LocalAgentStorageCompactResult>,
  }
}
