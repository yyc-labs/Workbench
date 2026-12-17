import { ipcMain } from 'electron'
import type { MemoryDiagnosticsOptions } from '../../../shared/diagnostics'
import { collectMemoryDiagnostics } from '../diagnostics/memory-diagnostics'
import { IPC } from '../ipc'

export function registerDiagnosticsIpcHandlers(): void {
  ipcMain.handle(IPC.DIAGNOSTICS_MEMORY_GET, (_event, options?: MemoryDiagnosticsOptions) => {
    return collectMemoryDiagnostics({ forceGc: options?.forceGc === true })
  })
}
