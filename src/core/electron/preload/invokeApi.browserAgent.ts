import { ipcRenderer } from 'electron'
import type { LocalAgentBrowserOperationResult, LocalAgentBrowserRestorePolicy, LocalAgentBrowserStatus, LocalAgentBrowserTestResult } from '../../shared/browserAgent/types'
import { IPC } from '../main/ipc'

export function createBrowserAgentInvokeApi() {
  return {
    getBrowserAgentStatus: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_GET_STATUS) as Promise<LocalAgentBrowserStatus>,
    getBrowserAgentRestorePolicy: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_GET_RESTORE_POLICY) as Promise<LocalAgentBrowserRestorePolicy>,
    focusBrowserAgent: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_FOCUS) as Promise<boolean>,
    closeBrowserAgent: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_CLOSE) as Promise<boolean>,
    openBrowserAgentStandalone: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_OPEN_STANDALONE) as Promise<LocalAgentBrowserOperationResult>,
    closeBrowserAgentStandalone: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_CLOSE_STANDALONE) as Promise<boolean>,
    testBrowserAgentConnection: () => ipcRenderer.invoke(IPC.BROWSER_AGENT_TEST) as Promise<LocalAgentBrowserTestResult>,
  }
}
