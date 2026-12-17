import { ipcRenderer } from 'electron'
import type { MemoryDiagnosticsOptions, MemoryDiagnosticsSnapshot } from '../../shared/diagnostics'
import { IPC } from '../main/ipc'

export function createDiagnosticsInvokeApi() {
  return {
    getMemoryDiagnostics: (options?: MemoryDiagnosticsOptions) => ipcRenderer.invoke(IPC.DIAGNOSTICS_MEMORY_GET, options) as Promise<MemoryDiagnosticsSnapshot>,
  }
}
