import { ipcMain } from 'electron'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerBrowserAgentIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.BROWSER_AGENT_GET_STATUS, () => deps.browserAgentService.getStatus())
  ipcMain.handle(IPC.BROWSER_AGENT_GET_RESTORE_POLICY, () => deps.browserAgentService.getRestorePolicy())
  ipcMain.handle(IPC.BROWSER_AGENT_FOCUS, () => deps.browserAgentService.focusAgentWindow())
  ipcMain.handle(IPC.BROWSER_AGENT_CLOSE, () => deps.browserAgentService.closeAgentBrowser())
  ipcMain.handle(IPC.BROWSER_AGENT_OPEN_STANDALONE, () => deps.browserAgentService.openStandalone())
  ipcMain.handle(IPC.BROWSER_AGENT_CLOSE_STANDALONE, () => deps.browserAgentService.closeStandalone())
  ipcMain.handle(IPC.BROWSER_AGENT_TEST, () => deps.browserAgentService.testConnection())
}
