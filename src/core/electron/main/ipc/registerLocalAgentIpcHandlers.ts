import { ipcMain } from 'electron'
import type { LocalAgentCommandRule } from '../../../shared/localAgent/commandRules'
import type { LocalAgentConfig, LocalAgentImportSource, LocalAgentPendingSendSnapshot, LocalAgentStartRunRequest, LocalAgentSteerInput } from '../../../shared/localAgent/types'
import { IPC } from '../ipc'
import { clearPendingSendSnapshot, reportPendingSendSnapshot } from '../local-agent/pending-send-mirror'
import type { RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerLocalAgentIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  const service = deps.localAgentService
  // 已经挂过 destroyed 清理的窗口：每次上报都挂一遍 once 会积出成堆监听器。
  const trackedSenders = new Set<number>()
  ipcMain.handle(IPC.LOCAL_AGENT_GET_CONFIG, () => service.getConfig())
  ipcMain.handle(IPC.LOCAL_AGENT_SAVE_CONFIG, (_event, config: LocalAgentConfig) => service.saveConfig(config))
  ipcMain.handle(IPC.LOCAL_AGENT_IMPORT_MODELS, (_event, source: LocalAgentImportSource) => service.importModels(source))
  ipcMain.handle(IPC.LOCAL_AGENT_LIST_RUNS, (_event, projectId?: string) => service.listRuns(projectId))
  ipcMain.handle(IPC.LOCAL_AGENT_GET_THREAD, (_event, projectId: string, threadId: string) => service.getThread(projectId, threadId))
  ipcMain.handle(IPC.LOCAL_AGENT_RENAME_THREAD, (_event, projectId: string, threadId: string, title: string) => service.renameThread(projectId, threadId, title))
  ipcMain.handle(IPC.LOCAL_AGENT_LIST_ARCHIVED_THREADS, (_event, projectId?: string) => service.listArchivedThreads(projectId))
  ipcMain.handle(IPC.LOCAL_AGENT_SET_THREAD_ARCHIVED, (_event, projectId: string, threadId: string, archived: boolean) => service.setThreadArchived(projectId, threadId, archived))
  ipcMain.handle(IPC.LOCAL_AGENT_DELETE_THREAD, (_event, projectId: string, threadId: string) => service.deleteThread(projectId, threadId))
  ipcMain.handle(IPC.LOCAL_AGENT_DELETE_RUN, (_event, projectId: string, runId: string) => service.deleteRun(projectId, runId))
  ipcMain.handle(IPC.LOCAL_AGENT_GET_RUN_CONTEXT, (_event, projectId: string, runId: string) => service.getRunContext(projectId, runId))
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_PATHS, (_event, projectId: string, threadId: string | null) => service.getStoragePaths(projectId, threadId))
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_INFO, () => service.getStorageInfo())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_RELOCATE, () => service.relocateStorage())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_CLEAR_LEGACY, () => service.clearLegacyStorage())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_USAGE, () => service.getStorageUsage())
  ipcMain.handle(IPC.LOCAL_AGENT_STORAGE_COMPACT, () => service.compactStorage())
  ipcMain.handle(IPC.LOCAL_AGENT_THREAD_PROMPT_STATUS, (_event, projectId: string, threadId: string) => service.getThreadPromptStatus(projectId, threadId))
  ipcMain.handle(IPC.LOCAL_AGENT_SUBAGENT_TRANSCRIPT, (_event, filePath: string) => service.readSubagentTranscript(filePath))
  ipcMain.handle(IPC.LOCAL_AGENT_START_RUN, (_event, request: LocalAgentStartRunRequest) => service.startRun(request))
  ipcMain.handle(IPC.LOCAL_AGENT_CANCEL_RUN, (_event, projectId: string, runId: string) => service.cancelRun(projectId, runId))
  ipcMain.handle(IPC.LOCAL_AGENT_STEER_RUN, (_event, projectId: string, runId: string, input: LocalAgentSteerInput) => service.steerRun(projectId, runId, input))
  ipcMain.handle(IPC.LOCAL_AGENT_LIST_QUEUED, (_event, projectId: string) => service.listQueued(projectId))
  ipcMain.handle(IPC.LOCAL_AGENT_REMOVE_QUEUED, (_event, projectId: string, runId: string) => service.removeQueued(projectId, runId))
  ipcMain.handle(IPC.LOCAL_AGENT_PROMOTE_QUEUED, (_event, projectId: string, runId: string) => service.promoteQueued(projectId, runId))
  /**
   * 桌面窗口上报「待发送队列」快照：只做只读镜像，聚合结果同步给已配对的手机。
   * 不建 run、不写盘、不改队列——电脑上的排队语义一点没变。
   */
  ipcMain.handle(IPC.LOCAL_AGENT_REPORT_PENDING_SEND, (event, snapshot: LocalAgentPendingSendSnapshot) => {
    const senderId = event.sender.id
    if (!trackedSenders.has(senderId)) {
      trackedSenders.add(senderId)
      event.sender.once('destroyed', () => {
        trackedSenders.delete(senderId)
        const changed = clearPendingSendSnapshot(senderId)
        if (changed.length > 0) deps.remoteGatewayService.notifyPendingSendQueue(changed)
      })
    }
    const changed = reportPendingSendSnapshot(senderId, Array.isArray(snapshot) ? snapshot : [])
    if (changed.length > 0) deps.remoteGatewayService.notifyPendingSendQueue(changed)
    return true
  })
  ipcMain.handle(IPC.LOCAL_AGENT_LIST_COMMAND_RULES, (_event, projectId: string) => service.listCommandRules(projectId))
  ipcMain.handle(IPC.LOCAL_AGENT_ADD_COMMAND_RULES, (_event, projectId: string, rules: LocalAgentCommandRule[]) => service.addCommandRules(projectId, rules))
  ipcMain.handle(IPC.LOCAL_AGENT_REMOVE_COMMAND_RULE, (_event, projectId: string, pattern: string) => service.removeCommandRule(projectId, pattern))
  ipcMain.handle(IPC.LOCAL_AGENT_COMPRESS_CONTEXT, (_event, projectId: string, threadId: string) => service.compressContext({ projectId, threadId }))
  ipcMain.handle(IPC.LOCAL_AGENT_UNDO_RUN, (_event, projectId: string, runId: string) => service.undoRun(projectId, runId))
  ipcMain.handle(IPC.LOCAL_AGENT_CHANGE_DIFF, (_event, projectId: string, firstRunId: string, firstSeq: number, lastRunId: string, lastSeq: number) => service.getChangeDiff(projectId, firstRunId, firstSeq, lastRunId, lastSeq))
  ipcMain.handle(IPC.LOCAL_AGENT_CHECKPOINT_PREVIEW, (_event, projectId: string, runId: string) => service.previewCheckpoint(projectId, runId))
  ipcMain.handle(IPC.LOCAL_AGENT_CHECKPOINT_RESTORE, (_event, projectId: string, runId: string, paths: string[], removeUntracked: string[]) => service.restoreCheckpoint(projectId, runId, paths, removeUntracked))
}
