import { ipcRenderer } from 'electron'
import { IPC } from '../main/ipc'

export function createMarkdownDocumentInvokeApi() {
  return {
    saveMarkdownDocumentPastedImageAs: (dataBase64: string, extension: string, suggestedName?: string) => ipcRenderer.invoke(IPC.MARKDOWN_DOCUMENT_PASTED_IMAGE_SAVE_AS, dataBase64, extension, suggestedName),
  }
}
