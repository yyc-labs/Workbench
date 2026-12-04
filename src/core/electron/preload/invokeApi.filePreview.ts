import { ipcRenderer } from 'electron'
import { IPC } from '../main/ipc'

export function createFilePreviewInvokeApi() {
  return {
    selectFilePreview: () => ipcRenderer.invoke(IPC.FILE_PREVIEW_SELECT),
    readFilePreview: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_READ, filePath),
    readFilePreviewBinary: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_READ_BINARY, filePath),
    prepareFilePreviewStream: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_PREPARE_STREAM, filePath),
    writeFilePreview: (filePath: string, content: string, expectedMtimeMs: number) => ipcRenderer.invoke(IPC.FILE_PREVIEW_WRITE, filePath, content, expectedMtimeMs),
    openFilePreviewInSystem: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_OPEN_SYSTEM, filePath),
    listFilePreviewHistory: () => ipcRenderer.invoke(IPC.FILE_PREVIEW_HISTORY_LIST),
    removeFilePreviewHistory: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_HISTORY_REMOVE, filePath),
    clearFilePreviewHistory: () => ipcRenderer.invoke(IPC.FILE_PREVIEW_HISTORY_CLEAR),
    consumePendingFilePreviewOpen: () => ipcRenderer.invoke(IPC.FILE_PREVIEW_CONSUME_PENDING),
    routeFilePreviewOpen: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_ROUTE_OPEN, filePath),
    planDroppedPaths: (paths: string[]) => ipcRenderer.invoke(IPC.FILE_PREVIEW_PLAN_DROP, paths),
    previewFilePreviewDocx: (filePath: string, requestId?: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_DOCX_PREVIEW, filePath, requestId),
    readFilePreviewDocxSource: (filePath: string) => ipcRenderer.invoke(IPC.FILE_PREVIEW_DOCX_READ_SOURCE, filePath),
  }
}
