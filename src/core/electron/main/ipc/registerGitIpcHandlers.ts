import { ipcMain } from 'electron'
import type { GitConflictFileRequest, GitFileDiffRequest, GitFileDiffSidesRequest, GitOperationRequest, GitProjectConfigUpdateRequest, GitResolveConflictRequest, GitSetFileStageRequest, GitSetFilesStageRequest, GitStashActionRequest, GitStashSaveRequest, GitStatusOptimizationRequest } from '../../../shared/types'
import { IPC } from '../ipc'
import { normalizeGitRequest, type RegisterIpcHandlersDependencies } from './registerIpcHandlers.shared'

export function registerGitIpcHandlers(deps: RegisterIpcHandlersDependencies): void {
  ipcMain.handle(IPC.GIT_GET_LATEST_COMMIT, async (_event, repoRoot: string) => {
    return deps.gitService.readRecentCommits(repoRoot)
  })

  ipcMain.handle(IPC.GIT_GET_COMMIT_HISTORY, async (_event, repoRoot: string, skip: number, limit: number) => {
    if (typeof repoRoot !== 'string' || !repoRoot.trim()) return []
    return deps.gitService.readCommitHistoryPage(repoRoot, skip, limit)
  })

  ipcMain.handle(IPC.GIT_LIST_REPOSITORIES, async (_event, workspacePath: string) => {
    return deps.gitService.listGitRepositories(workspacePath)
  })

  ipcMain.handle(IPC.GIT_GET_REPOSITORY_SNAPSHOT, async (_event, repoRoot: string, changedFilesLimit?: number) => {
    return deps.gitService.readGitRepositorySnapshot(repoRoot, 'ui-refresh', { changedFilesLimit })
  })

  ipcMain.handle(IPC.GIT_GET_REPOSITORY_SNAPSHOT_LIGHT, async (_event, repoRoot: string, changedFilesLimit?: number) => {
    return deps.gitService.readGitRepositorySnapshot(repoRoot, 'ui-refresh-light', { lightweight: true, changedFilesLimit })
  })

  ipcMain.handle(IPC.GIT_GET_STATUS_OPTIMIZATION, async (_event, repoRoot: string) => {
    return deps.gitService.getGitStatusOptimization(repoRoot)
  })

  ipcMain.handle(IPC.GIT_SET_STATUS_OPTIMIZATION, async (_event, request: GitStatusOptimizationRequest) => {
    return deps.gitService.setGitStatusOptimization(request)
  })

  ipcMain.handle(IPC.GIT_GET_PROJECT_CONFIG, async (_event, repoRoot: string) => {
    return deps.gitService.getGitProjectConfig(typeof repoRoot === 'string' ? repoRoot : '')
  })

  ipcMain.handle(IPC.GIT_SET_PROJECT_CONFIG, async (_event, request: GitProjectConfigUpdateRequest) => {
    return deps.gitService.setGitProjectConfig(request)
  })

  ipcMain.handle(IPC.GIT_RUN_OPERATION, async (_event, request: GitOperationRequest) => {
    return deps.gitService.runGitOperation(normalizeGitRequest(request) as GitOperationRequest)
  })

  ipcMain.handle(IPC.GIT_GET_STASH_DETAILS, async (_event, repoRoot: string) => {
    return deps.gitService.getGitStashDetails(repoRoot)
  })

  ipcMain.handle(IPC.GIT_LIST_STASHES, async (_event, repoRoot: string) => {
    return deps.gitService.listGitStashes(typeof repoRoot === 'string' ? repoRoot : '')
  })

  ipcMain.handle(IPC.GIT_STASH_ACTION, async (_event, request: GitStashActionRequest) => {
    return deps.gitService.runGitStashAction(request)
  })

  ipcMain.handle(IPC.GIT_STASH_SAVE, async (_event, request: GitStashSaveRequest) => {
    return deps.gitService.saveGitStash(request)
  })

  ipcMain.handle(IPC.GIT_SET_FILE_STAGE, async (_event, request: GitSetFileStageRequest) => {
    return deps.gitService.setGitFileStage(normalizeGitRequest(request) as GitSetFileStageRequest)
  })

  ipcMain.handle(IPC.GIT_SET_FILES_STAGE, async (_event, request: GitSetFilesStageRequest) => {
    const safeRequest: GitSetFilesStageRequest = {
      ...normalizeGitRequest(request),
      filePaths: Array.isArray(request?.filePaths) ? request.filePaths.filter((item): item is string => typeof item === 'string') : [],
    }
    return deps.gitService.setGitFilesStage(safeRequest)
  })

  ipcMain.handle(IPC.GIT_GET_FILE_DIFF, async (_event, request: GitFileDiffRequest) => {
    return deps.gitService.getGitFileDiff(normalizeGitRequest(request) as GitFileDiffRequest)
  })

  ipcMain.handle(IPC.GIT_GET_FILE_DIFF_SIDES, async (_event, request: GitFileDiffSidesRequest) => {
    return deps.gitService.getGitFileDiffSides(normalizeGitRequest(request) as GitFileDiffSidesRequest)
  })

  ipcMain.handle(IPC.GIT_GET_CONFLICT_FILE, async (_event, request: GitConflictFileRequest) => {
    return deps.gitService.getGitConflictFile(normalizeGitRequest(request) as GitConflictFileRequest)
  })

  ipcMain.handle(IPC.GIT_RESOLVE_CONFLICT_FILE, async (_event, request: GitResolveConflictRequest) => {
    return deps.gitService.resolveGitConflictFile(normalizeGitRequest(request) as GitResolveConflictRequest)
  })
}
