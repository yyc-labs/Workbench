import { ipcMain } from 'electron'
import { IPC } from '../ipc'
import { MarkdownDocumentService } from '../markdown-document/markdownDocumentService'

/**
 * Markdown 富文本编辑器粘贴图片另存为的 IPC。
 * 文档打开/编辑链路已统一并入全局文件预览（file-preview domain）。
 */
export function registerMarkdownDocumentIpcHandlers(service: MarkdownDocumentService): void {
  ipcMain.handle(IPC.MARKDOWN_DOCUMENT_PASTED_IMAGE_SAVE_AS, (_event, dataBase64: string, extension: string, suggestedName?: string) => service.savePastedImageAs(dataBase64, extension, suggestedName))
}
