import { ipcMain } from 'electron'
import type { ProjectFileArchiveEntry, ProjectFileContentSearchOptions, ProjectFileTreeOptions } from '../../../shared/types'
import { IPC } from '../ipc'
import type { ProjectTreeWatcher } from '../project-file/tree-watcher'
import {
  cancelDocxPreview,
  copyProjectEntriesToClipboard,
  copyProjectEntriesZipToClipboard,
  copyProjectFileToClipboard,
  copyProjectFolderZipToClipboard,
  createProjectFolderZip,
  getProjectFileAutoLoadDecision,
  listProjectDirectoryFiles,
  listProjectFiles,
  openProjectFileInSystem,
  prepareProjectFileBinaryStream,
  previewDocxFile,
  previewStandaloneDocxFile,
  readDocxSource,
  readProjectFile,
  readProjectFileBinaryBytes,
  readStandaloneDocxSource,
  revealProjectFileInFileManager,
  searchProjectContent,
  searchProjectDirectories,
  searchProjectFiles,
  statProjectFile,
  writeProjectFile,
  writeProjectImageFile,
} from '../project-file-service'
import { withProjectFileErrors } from './registerIpcHandlers.shared'

export function registerProjectFileIpcHandlers(projectTreeWatcher: ProjectTreeWatcher): void {
  ipcMain.handle(IPC.PROJECT_FILE_TREE_WATCH_START, (_event, projectPath: string) => {
    projectTreeWatcher.watch(projectPath)
  })

  ipcMain.handle(IPC.PROJECT_FILE_TREE_WATCH_STOP, (_event, projectPath: string) => {
    projectTreeWatcher.unwatch(projectPath)
  })

  // 登记编辑器当前聚焦的文件：主进程只在该文件被外部改动时推事件，替代 renderer mtime 轮询。
  ipcMain.handle(IPC.PROJECT_FILE_FOCUS, (_event, projectPath: string, relativePath: string | null) => {
    projectTreeWatcher.setFocus(projectPath, relativePath)
  })

  // 批量关注/释放文件内容变更（YScene 场景要同时感知入口清单与它引用的多个 SVG 模块）。
  ipcMain.handle(IPC.PROJECT_FILE_TRACK_FILES, (_event, projectPath: string, relativePaths: string[]) => {
    projectTreeWatcher.trackFiles(projectPath, relativePaths)
  })

  ipcMain.handle(IPC.PROJECT_FILE_UNTRACK_FILES, (_event, projectPath: string, relativePaths: string[]) => {
    projectTreeWatcher.untrackFiles(projectPath, relativePaths)
  })

  ipcMain.handle(IPC.PROJECT_FILE_AUTOLOAD_DECISION, async (_event, projectPath: string) => {
    return withProjectFileErrors(() => getProjectFileAutoLoadDecision(projectPath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_TREE, async (_event, projectPath: string, options?: ProjectFileTreeOptions) => {
    // 诊断日志：定位「文件树一直加载」是 IPC 挂起还是渲染层状态机卡住。
    const startedAt = Date.now()
    console.log(`[project-file:diag] tree start ${projectPath} invalidateCache=${Boolean(options?.invalidateCache)}`)
    const result = await withProjectFileErrors(() => listProjectFiles(projectPath, options))
    console.log(`[project-file:diag] tree end ${projectPath} +${Date.now() - startedAt}ms`)
    return result
  })

  ipcMain.handle(IPC.PROJECT_FILE_TREE_DIRECTORY, async (_event, projectPath: string, directoryRelativePath: string | null) => {
    const startedAt = Date.now()
    console.log(`[project-file:diag] tree-dir start ${projectPath} ::${directoryRelativePath ?? ''}`)
    const result = await withProjectFileErrors(() => listProjectDirectoryFiles(projectPath, directoryRelativePath))
    console.log(`[project-file:diag] tree-dir end ${projectPath} ::${directoryRelativePath ?? ''} +${Date.now() - startedAt}ms`)
    return result
  })

  ipcMain.handle(IPC.PROJECT_FILE_SEARCH, async (_event, projectPath: string, query: string, folderRelativePath?: string) => {
    const startedAt = Date.now()
    console.log(`[project-file:diag] search start ${projectPath} q=${query} folder=${folderRelativePath ?? '/'}`)
    const result = await withProjectFileErrors(() => searchProjectFiles(projectPath, query, folderRelativePath))
    console.log(`[project-file:diag] search end ${projectPath} q=${query} +${Date.now() - startedAt}ms`)
    return result
  })

  ipcMain.handle(IPC.PROJECT_FILE_SEARCH_DIRECTORIES, async (_event, projectPath: string, query: string, folderRelativePath?: string) => {
    return withProjectFileErrors(() => searchProjectDirectories(projectPath, query, folderRelativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_CONTENT_SEARCH, async (_event, projectPath: string, query: string, options?: ProjectFileContentSearchOptions) => {
    return withProjectFileErrors(() => searchProjectContent(projectPath, query, options))
  })

  ipcMain.handle(IPC.PROJECT_FILE_READ, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => readProjectFile(projectPath, relativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_STAT, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => statProjectFile(projectPath, relativePath))
  })

  // 二进制预览：图片/音视频只发流式 URL（支持 Range），PDF 回字节（pdfjs 需要完整字节）。
  ipcMain.handle(IPC.PROJECT_FILE_PREPARE_STREAM, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => prepareProjectFileBinaryStream(projectPath, relativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_READ_BYTES, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => readProjectFileBinaryBytes(projectPath, relativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_WRITE, async (_event, projectPath: string, relativePath: string, content: string, expectedMtimeMs?: number) => {
    // 先登记自写再落盘：随后 fs.watch 回吐的 change 事件落在抑制窗口内，不会被当成外部变更。
    projectTreeWatcher.noteSelfWrite(projectPath, relativePath)
    return withProjectFileErrors(() => writeProjectFile(projectPath, relativePath, content, expectedMtimeMs))
  })

  ipcMain.handle(IPC.PROJECT_FILE_WRITE_IMAGE, async (_event, projectPath: string, targetDirectoryRelativePath: string, extension: string, dataBase64: string) => {
    return withProjectFileErrors(() => writeProjectImageFile(projectPath, targetDirectoryRelativePath, extension, dataBase64))
  })

  ipcMain.handle(IPC.PROJECT_FILE_DOCX_PREVIEW, async (_event, projectPath: string, relativePath: string, requestId?: string) => {
    return withProjectFileErrors(() => previewDocxFile(projectPath, relativePath, requestId))
  })

  ipcMain.handle(IPC.PROJECT_FILE_DOCX_PREVIEW_CANCEL, async (_event, requestId: string) => {
    cancelDocxPreview(requestId)
  })

  ipcMain.handle(IPC.PROJECT_FILE_DOCX_READ_SOURCE, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => readDocxSource(projectPath, relativePath))
  })

  // 全局文件预览（.docx 不是项目内文件）：任意绝对路径，按同一套大小限制/转换队列处理。
  ipcMain.handle(IPC.FILE_PREVIEW_DOCX_PREVIEW, async (_event, filePath: string, requestId?: string) => {
    return withProjectFileErrors(() => previewStandaloneDocxFile(filePath, requestId))
  })

  ipcMain.handle(IPC.FILE_PREVIEW_DOCX_READ_SOURCE, async (_event, filePath: string) => {
    return withProjectFileErrors(() => readStandaloneDocxSource(filePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_OPEN_PATH, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => openProjectFileInSystem(projectPath, relativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_REVEAL, async (_event, projectPath: string, relativePath: string) => {
    return withProjectFileErrors(() => revealProjectFileInFileManager(projectPath, relativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_ZIP, async (_event, projectPath: string, folderRelativePath: string, zipName: string) => {
    return withProjectFileErrors(() => createProjectFolderZip(projectPath, folderRelativePath, zipName))
  })

  ipcMain.handle(IPC.PROJECT_FILE_ZIP_CLIPBOARD, async (_event, projectPath: string, folderRelativePath: string, zipName: string) => {
    return withProjectFileErrors(() => copyProjectFolderZipToClipboard(projectPath, folderRelativePath, zipName))
  })

  ipcMain.handle(IPC.PROJECT_FILE_CLIPBOARD, async (_event, projectPath: string, fileRelativePath: string) => {
    return withProjectFileErrors(() => copyProjectFileToClipboard(projectPath, fileRelativePath))
  })

  ipcMain.handle(IPC.PROJECT_FILE_CLIPBOARD_ENTRIES, async (_event, projectPath: string, entries: ProjectFileArchiveEntry[]) => {
    return withProjectFileErrors(() => copyProjectEntriesToClipboard(projectPath, entries))
  })

  ipcMain.handle(IPC.PROJECT_FILE_ZIP_ENTRIES_CLIPBOARD, async (_event, projectPath: string, entries: ProjectFileArchiveEntry[], zipName?: string) => {
    return withProjectFileErrors(() => copyProjectEntriesZipToClipboard(projectPath, entries, zipName))
  })
}
