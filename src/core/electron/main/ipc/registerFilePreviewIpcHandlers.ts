import { ipcMain } from 'electron'
import { planDroppedFileSystemPaths } from '../file-preview/droppedPathPlan'
import type { FilePreviewOpenRequestStore } from '../file-preview/filePreviewOpenRequest'
import type { FilePreviewService } from '../file-preview/filePreviewService'
import { IPC } from '../ipc'

export function registerFilePreviewIpcHandlers(service: FilePreviewService, openRequestStore: FilePreviewOpenRequestStore, routeFilePreviewOpen: (filePath: string, options?: { allowUnsupported?: boolean }) => void): void {
  ipcMain.handle(IPC.FILE_PREVIEW_SELECT, () => service.select())
  ipcMain.handle(IPC.FILE_PREVIEW_READ, (_event, filePath: string) => service.read(filePath))
  ipcMain.handle(IPC.FILE_PREVIEW_READ_BINARY, (_event, filePath: string) => service.readBinary(filePath))
  ipcMain.handle(IPC.FILE_PREVIEW_PREPARE_STREAM, (_event, filePath: string) => service.prepareStream(filePath))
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
    // 拖拽路径在 renderer 侧已按文件系统类型判定为普通文件，这里放行不支持预览的格式。
    routeFilePreviewOpen(filePath, { allowUnsupported: true })
    return true
  })
  ipcMain.handle(IPC.FILE_PREVIEW_PLAN_DROP, (_event, paths: unknown) => {
    const list = Array.isArray(paths) ? paths.filter((item): item is string => typeof item === 'string') : []
    return planDroppedFileSystemPaths(list)
  })
}
