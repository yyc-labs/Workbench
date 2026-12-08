import { ipcMain } from 'electron'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerBrowserAgentIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.BROWSER_AGENT_GET_STATUS, () => deps.browserAgentService.getStatus())
  ipcMain.handle(IPC.BROWSER_AGENT_FOCUS, () => deps.browserAgentService.focusAgentWindow())
}
