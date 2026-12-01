import { ipcMain } from 'electron'
import { IPC } from '../ipc'
import type { FilePreviewOpenRequestStore } from '../file-preview/filePreviewOpenRequest'
import type { FilePreviewService } from '../file-preview/filePreviewService'

export function registerFilePreviewIpcHandlers(service: FilePreviewService, openRequestStore: FilePreviewOpenRequestStore, routeFilePreviewOpen: (filePath: string) => void): void {
  ipcMain.handle(IPC.FILE_PREVIEW_SELECT, () => service.select())
  ipcMain.handle(IPC.FILE_PREVIEW_READ, (_event, filePath: string) => service.read(filePath))
  ipcMain.handle(IPC.FILE_PREVIEW_READ_BINARY, (_event, filePath: string) => service.readBinary(filePath))
  ipcMain.handle(IPC.FILE_PREVIEW_WRITE, (_event, filePath: string, content: string, expectedMtimeMs: number) => service.write(filePath, content, expectedMtimeMs))
  ipcMain.handle(IPC.FILE_PREVIEW_OPEN_SYSTEM, (_event, filePath: string) => service.openInSystem(filePath))
  ipcMain.handle(IPC.FILE_PREVIEW_HISTORY_LIST, () => service.listHistory())
  ipcMain.handle(IPC.FILE_PREVIEW_HISTORY_REMOVE, (_event, filePath: string) => {
    openRequestStore.clearForPath(filePath)
    return service.removeHistory(filePath)
  })
  ipcMain.handle(IPC.FILE_PREVIEW_HISTORY_CLEAR, () => service.clearHistory())
  ipcMain.handle(IPC.FILE_PREVIEW_CONSUME_PENDING, () => openRequestStore.consume())
  ipcMain.handle(IPC.FILE_PREVIEW_ROUTE_OPEN, (_event, filePath: string) => {
    routeFilePreviewOpen(filePath)
    return true
  })
}
