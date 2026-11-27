import { ipcRenderer } from 'electron'
import type { BackfillCodeSnapshotResult, CaptureCodeSnapshotRequest, CaptureCodeSnapshotResult, CodeSnapshotCompareResult, CodeSnapshotContentResult, CodeSnapshotExportResult, CodeSnapshotGcResult, CodeSnapshotReadFallback, CodeSnapshotSummary, ProjectSnapshotStats } from '../../shared/codeSnapshot/types'
import { IPC } from '../main/ipc'

export function createCodeSnapshotInvokeApi() {
  return {
    captureCodeSnapshot: (request: CaptureCodeSnapshotRequest) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_CAPTURE, request) as Promise<CaptureCodeSnapshotResult>,

    getCodeSnapshot: (refKey: string, fallback?: CodeSnapshotReadFallback) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_GET, refKey, fallback) as Promise<CodeSnapshotContentResult>,

    compareCodeSnapshot: (refKey: string, fallback?: CodeSnapshotReadFallback) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_COMPARE, refKey, fallback) as Promise<CodeSnapshotCompareResult>,

    listSessionCodeSnapshots: (projectId: string, sessionId: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_LIST_SESSION, projectId, sessionId) as Promise<CodeSnapshotSummary[]>,

    getCodeSnapshotStats: (projectId: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_STATS, projectId) as Promise<ProjectSnapshotStats>,

    getCodeSnapshotStatsAll: () => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_STATS_ALL) as Promise<ProjectSnapshotStats[]>,

    pruneCodeSnapshots: (projectId?: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_PRUNE, projectId) as Promise<CodeSnapshotGcResult>,

    clearCodeSnapshots: (projectId: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_CLEAR, projectId) as Promise<CodeSnapshotGcResult>,

    exportCodeSnapshots: (projectId: string, filePath?: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_EXPORT, projectId, filePath) as Promise<CodeSnapshotExportResult>,

    importCodeSnapshots: (projectId: string, filePath: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_IMPORT, projectId, filePath) as Promise<CodeSnapshotExportResult>,

    backfillCodeSnapshots: (projectId: string) => ipcRenderer.invoke(IPC.CODE_SNAPSHOT_BACKFILL, projectId) as Promise<BackfillCodeSnapshotResult>,
  }
}
