import { ipcRenderer } from 'electron'
import { IPC } from '../main/ipc'
import type {
  TranscriptFileScanSummary,
  TranscriptImportedEvent,
  TranscriptExternalImportPayload,
  TranscriptFileReference,
  TranscriptGatewayImportPayload,
  TranscriptSession,
  TranscriptSessionSummary,
  TranscriptShareListResult,
  TranscriptShareStartPayload,
  TranscriptShareStartResult,
  TranscriptImportPayload,
  TranscriptUpdatePayload,
} from '../../shared/types'

export function createTranscriptInvokeApi() {
  return {
    importTranscript: (payload: TranscriptImportPayload) => ipcRenderer.invoke(IPC.TRANSCRIPT_IMPORT, payload) as Promise<TranscriptSession>,

    importExternalTranscript: (payload: TranscriptExternalImportPayload) => ipcRenderer.invoke(IPC.TRANSCRIPT_IMPORT_EXTERNAL, payload) as Promise<TranscriptImportedEvent>,

    importTranscriptViaGateway: (payload: TranscriptGatewayImportPayload) =>
      ipcRenderer.invoke(IPC.TRANSCRIPT_IMPORT_VIA_GATEWAY, payload) as Promise<{
        ok: boolean
        projectId: string
        sessionId: string
        title: string
        sourceType: string
        openViewer: boolean
      }>,

    listProjectTranscripts: (projectId: string) => ipcRenderer.invoke(IPC.TRANSCRIPT_LIST, projectId) as Promise<TranscriptSessionSummary[]>,

    rescanProjectTranscriptFiles: (projectId?: string) => ipcRenderer.invoke(IPC.TRANSCRIPT_RESCAN_FILES, projectId) as Promise<TranscriptFileScanSummary[]>,

    listProjectTranscriptFileReferences: (projectId: string, relativePath: string) => ipcRenderer.invoke(IPC.TRANSCRIPT_LIST_FILE_REFERENCES, projectId, relativePath) as Promise<TranscriptFileReference[]>,

    listAllTranscripts: () => ipcRenderer.invoke(IPC.TRANSCRIPT_LIST_ALL) as Promise<Array<{ projectId: string; summaries: TranscriptSessionSummary[] }>>,

    getTranscript: (projectId: string, transcriptId: string) => ipcRenderer.invoke(IPC.TRANSCRIPT_GET, projectId, transcriptId) as Promise<TranscriptSession | null>,

    updateTranscript: (payload: TranscriptUpdatePayload) => ipcRenderer.invoke(IPC.TRANSCRIPT_UPDATE, payload) as Promise<TranscriptSession>,

    deleteTranscript: (projectId: string, transcriptId: string) => ipcRenderer.invoke(IPC.TRANSCRIPT_DELETE, projectId, transcriptId) as Promise<boolean>,

    startTranscriptShare: (payload: TranscriptShareStartPayload) => ipcRenderer.invoke(IPC.TRANSCRIPT_SHARE_START, payload) as Promise<TranscriptShareStartResult>,

    stopTranscriptShare: (token: string) => ipcRenderer.invoke(IPC.TRANSCRIPT_SHARE_STOP, token) as Promise<TranscriptShareListResult>,

    listTranscriptShares: () => ipcRenderer.invoke(IPC.TRANSCRIPT_SHARE_LIST) as Promise<TranscriptShareListResult>,
  }
}
