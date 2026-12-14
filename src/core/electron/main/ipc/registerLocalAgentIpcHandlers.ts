import { ipcMain } from 'electron'
import type { LocalAgentConfig, LocalAgentImportSource } from '../../../shared/localAgent/types'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

/**
 * 本机 Agent 的配置 / 模型 / 存储管理入口。
 *
 * 会话（列表、正文、发送、队列、撤销、压缩、归档、删除…）全部走 Agent Runtime IPC；
 * 这里只保留不属于会话生命周期、且设置页长期复用的数据源。
 */
export function registerLocalAgentIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  const service = deps.localAgentService
  ipcMain.handle(IPC.LOCAL_AGENT_GET_CONFIG, () => service.getConfig())
  ipcMain.handle(IPC.LOCAL_AGENT_SAVE_CONFIG, (_event, config: LocalAgentConfig) => service.saveConfig(config))
  ipcMain.handle(IPC.LOCAL_AGENT_IMPORT_MODELS, (_event, source: LocalAgentImportSource) => service.importModels(source))
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_INFO, () => service.getStorageInfo())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_RELOCATE, () => service.relocateStorage())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_CLEAR_LEGACY, () => service.clearLegacyStorage())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_USAGE, () => service.getStorageUsage())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_COMPACT, () => service.compactStorage())
}
