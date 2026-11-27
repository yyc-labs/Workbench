import { ipcMain } from 'electron'
import type { CaptureCodeSnapshotRequest, CodeSnapshotReadFallback } from '../../../shared/codeSnapshot/types'
import { IPC } from '../ipc'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'
import { withProjectFileErrors } from './registerIpcHandlers.shared'

/**
 * 快照域只做转发：抓取/解析/回填的业务判定全在 main/code-snapshot domain 里，
 * renderer 不感知 SQLite 与对象库的存在（AGENTS.md §2.3）。
 */
export function registerCodeSnapshotIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.CODE_SNAPSHOT_CAPTURE, async (_event, request: CaptureCodeSnapshotRequest) => {
    return withProjectFileErrors(() => deps.codeSnapshotService.capture(request))
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_GET, (_event, refKey: string, fallback?: CodeSnapshotReadFallback) => {
    return deps.codeSnapshotService.getContent(refKey, fallback)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_COMPARE, (_event, refKey: string, fallback?: CodeSnapshotReadFallback) => {
    return deps.codeSnapshotService.compareWithLive(refKey, fallback)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_LIST_SESSION, (_event, projectId: string, sessionId: string) => {
    return deps.codeSnapshotService.listSession(projectId, sessionId)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_STATS, (_event, projectId: string) => {
    return deps.codeSnapshotService.stats(projectId)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_STATS_ALL, () => {
    return deps.codeSnapshotService.statsAll()
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_PRUNE, (_event, projectId?: string) => {
    return deps.codeSnapshotService.prune(projectId)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_CLEAR, (_event, projectId: string) => {
    return deps.codeSnapshotService.clearProject(projectId)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_EXPORT, (_event, projectId: string, filePath?: string) => {
    return deps.codeSnapshotService.exportSnapshots(projectId, filePath)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_IMPORT, (_event, projectId: string, filePath: string) => {
    return deps.codeSnapshotService.importSnapshots(projectId, filePath)
  })

  ipcMain.handle(IPC.CODE_SNAPSHOT_BACKFILL, (_event, projectId: string) => {
    return deps.codeSnapshotService.backfillNow(projectId)
  })
}
