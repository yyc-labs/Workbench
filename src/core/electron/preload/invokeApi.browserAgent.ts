import { ipcRenderer } from 'electron'
import type { LocalAgentBrowserStatus } from '../../shared/browserAgent/types'
import { IPC } from '../main/ipc'

export function createBrowserAgentInvokeApi() {
  return {
    getBrowserAgentStatus: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_GET_STATUS) as Promise<LocalAgentBrowserStatus>,
    focusBrowserAgent: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_FOCUS) as Promise<boolean>,
  }
}
