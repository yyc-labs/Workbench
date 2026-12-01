import { ipcRenderer } from 'electron'
import type { GitConflictFileRequest, GitFileDiffRequest, GitFileDiffSidesRequest, GitOperationRequest, GitProjectConfigUpdateRequest, GitResolveConflictRequest, GitSetFileStageRequest, GitSetFilesStageRequest, GitStashActionRequest, GitStashSaveRequest, GitStatusOptimizationRequest } from '../../shared/types'
import { IPC } from '../main/ipc'

export function createGitInvokeApi() {
  return {
    // Git 性能埋点开关（默认关闭）；renderer 侧计时仅在开启时输出，见 docs/todo/04-ai-commit-与-git-plan-detail.md §2。
    gitTraceEnabled: process.env.WORKBENCH_GIT_TRACE === '1',

    getLatestCommit: (repoRoot: string) => ipcRenderer.invoke(IPC.GIT_GET_LATEST_COMMIT, repoRoot),

    getCommitHistory: (repoRoot: string, skip: number, limit?: number) => ipcRenderer.invoke(IPC.GIT_GET_COMMIT_HISTORY, repoRoot, skip, limit),

    listGitRepositories: (workspacePath: string) => ipcRenderer.invoke(IPC.GIT_LIST_REPOSITORIES, workspacePath),

    getGitRepositorySnapshot: (repoRoot: string, changedFilesLimit?: number) => ipcRenderer.invoke(IPC.GIT_GET_REPOSITORY_SNAPSHOT, repoRoot, changedFilesLimit),

    getGitRepositorySnapshotLight: (repoRoot: string, changedFilesLimit?: number) => ipcRenderer.invoke(IPC.GIT_GET_REPOSITORY_SNAPSHOT_LIGHT, repoRoot, changedFilesLimit),

    getGitStatusOptimization: (repoRoot: string) => ipcRenderer.invoke(IPC.GIT_GET_STATUS_OPTIMIZATION, repoRoot),

    setGitStatusOptimization: (request: GitStatusOptimizationRequest) => ipcRenderer.invoke(IPC.GIT_SET_STATUS_OPTIMIZATION, request),

    getGitProjectConfig: (repoRoot: string) => ipcRenderer.invoke(IPC.GIT_GET_PROJECT_CONFIG, repoRoot),

    setGitProjectConfig: (request: GitProjectConfigUpdateRequest) => ipcRenderer.invoke(IPC.GIT_SET_PROJECT_CONFIG, request),

    runGitOperation: (request: GitOperationRequest) => ipcRenderer.invoke(IPC.GIT_RUN_OPERATION, request),

    getGitStashDetails: (repoRoot: string) => ipcRenderer.invoke(IPC.GIT_GET_STASH_DETAILS, repoRoot),

    listGitStashes: (repoRoot: string) => ipcRenderer.invoke(IPC.GIT_LIST_STASHES, repoRoot),

    runGitStashAction: (request: GitStashActionRequest) => ipcRenderer.invoke(IPC.GIT_STASH_ACTION, request),

    saveGitStash: (request: GitStashSaveRequest) => ipcRenderer.invoke(IPC.GIT_STASH_SAVE, request),

    setGitFileStage: (request: GitSetFileStageRequest) => ipcRenderer.invoke(IPC.GIT_SET_FILE_STAGE, request),

    setGitFilesStage: (request: GitSetFilesStageRequest) => ipcRenderer.invoke(IPC.GIT_SET_FILES_STAGE, request),

    getGitFileDiff: (request: GitFileDiffRequest) => ipcRenderer.invoke(IPC.GIT_GET_FILE_DIFF, request),

    getGitFileDiffSides: (request: GitFileDiffSidesRequest) => ipcRenderer.invoke(IPC.GIT_GET_FILE_DIFF_SIDES, request),

    getGitConflictFile: (request: GitConflictFileRequest) => ipcRenderer.invoke(IPC.GIT_GET_CONFLICT_FILE, request),

    resolveGitConflictFile: (request: GitResolveConflictRequest) => ipcRenderer.invoke(IPC.GIT_RESOLVE_CONFLICT_FILE, request),
  }
}
