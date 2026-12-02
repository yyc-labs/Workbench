import type { StateCreator } from 'zustand'
import type { FilePreviewKind, FilePreviewReadResult } from '../../shared/types'
import { classifyMarkdownDocumentCompatibility, classifyMarkdownDocumentComplexity, inferMarkdownDocumentDisplayMode } from '../pages/file-preview/markdownDocumentCapabilities'
import type { MarkdownDocumentCompatibility, MarkdownDocumentComplexity } from '../pages/file-preview/markdownDocumentTypes'
import type { AppState } from './appStore.types'

export type FilePreviewDisplayMode = 'rich' | 'source' | 'preview' | 'edit' | 'split'

export type FilePreviewActive = {
  path: string
  kind: FilePreviewKind
  size: number
  mtimeMs: number
  /** 文本类文件为正文内容；图片/PDF/音视频为 null。 */
  content: string | null
}

function defaultModeForKind(kind: FilePreviewKind, content: string | null): FilePreviewDisplayMode {
  if (kind === 'markdown' && content != null) return inferMarkdownDocumentDisplayMode(content)
  if (kind === 'text') return 'edit'
  return 'preview'
}

/**
 * 打开请求序号：`readFilePreview` 是异步 IPC，先发的请求不一定先返回。
 * 拖拽文件进入预览页时，挂载瞬间可能同时发出「恢复历史首项」和「打开外部请求的文件」两次读盘，
 * 这里用序号让后发请求胜出，避免先发的旧请求晚到把画面覆盖成错的文件。
 */
let filePreviewOpenSequence = 0

function nextFilePreviewOpenSequence(): number {
  filePreviewOpenSequence += 1
  return filePreviewOpenSequence
}

export type FilePreviewSlice = Pick<
  AppState,
  | 'filePreviewHistory'
  | 'filePreviewActive'
  | 'filePreviewValue'
  | 'filePreviewMode'
  | 'filePreviewDirty'
  | 'filePreviewCompatibility'
  | 'filePreviewComplexity'
  | 'filePreviewLoading'
  | 'filePreviewSaving'
  | 'filePreviewError'
  | 'filePreviewConflict'
  | 'loadFilePreviewHistory'
  | 'openFilePreview'
  | 'reloadFilePreview'
  | 'setFilePreviewValue'
  | 'setFilePreviewMode'
  | 'saveFilePreview'
  | 'removeFilePreviewHistory'
  | 'clearFilePreviewHistory'
>

export const createFilePreviewActionsSlice: StateCreator<AppState, [], [], FilePreviewSlice> = (set, get) => ({
  filePreviewHistory: [],
  filePreviewActive: null,
  filePreviewValue: '',
  filePreviewMode: 'preview',
  filePreviewDirty: false,
  filePreviewCompatibility: null,
  filePreviewComplexity: null,
  filePreviewLoading: false,
  filePreviewSaving: false,
  filePreviewError: null,
  filePreviewConflict: false,
  loadFilePreviewHistory: async () => {
    const history = await window.electronAPI.listFilePreviewHistory()
    set({ filePreviewHistory: history })
  },
  openFilePreview: async (filePath: string, options?: { refreshHistory?: boolean }) => {
    const sequence = nextFilePreviewOpenSequence()
    set({ filePreviewLoading: true, filePreviewError: null, filePreviewConflict: false })
    try {
      const document: FilePreviewReadResult = await window.electronAPI.readFilePreview(filePath)
      if (sequence !== filePreviewOpenSequence) return
      const active: FilePreviewActive = { path: document.path, kind: document.kind, size: document.size, mtimeMs: document.mtimeMs, content: document.content }
      const markdownContent = document.kind === 'markdown' ? document.content : null
      set({
        filePreviewActive: active,
        filePreviewValue: document.content ?? '',
        filePreviewMode: defaultModeForKind(document.kind, document.content),
        filePreviewDirty: false,
        filePreviewCompatibility: markdownContent != null ? classifyMarkdownDocumentCompatibility(markdownContent) : null,
        filePreviewComplexity: markdownContent != null ? classifyMarkdownDocumentComplexity(markdownContent) : null,
        filePreviewLoading: false,
      })
      if (options?.refreshHistory) await get().loadFilePreviewHistory()
    } catch (error) {
      if (sequence !== filePreviewOpenSequence) return
      set({ filePreviewLoading: false, filePreviewError: error instanceof Error ? error.message : String(error) })
    }
  },
  reloadFilePreview: async () => {
    const active = get().filePreviewActive
    if (!active) return
    await get().openFilePreview(active.path, { refreshHistory: true })
  },
  setFilePreviewValue: (value: string) => set({ filePreviewValue: value, filePreviewDirty: value !== (get().filePreviewActive?.content ?? '') }),
  setFilePreviewMode: (mode: FilePreviewDisplayMode) => set({ filePreviewMode: mode }),
  saveFilePreview: async () => {
    const active = get().filePreviewActive
    const content = get().filePreviewValue
    if (!active || active.content === null || get().filePreviewSaving || (!get().filePreviewDirty && content === active.content)) return
    set({ filePreviewSaving: true, filePreviewError: null })
    try {
      const saved = await window.electronAPI.writeFilePreview(active.path, content, active.mtimeMs)
      set({
        filePreviewActive: { ...active, ...saved, content },
        filePreviewSaving: false,
        filePreviewConflict: false,
        filePreviewDirty: false,
      })
    } catch (error) {
      set({ filePreviewSaving: false, filePreviewConflict: (error as { code?: string }).code === 'conflict', filePreviewError: error instanceof Error ? error.message : String(error) })
    }
  },
  clearFilePreviewHistory: async () => {
    const active = get().filePreviewActive
    const activeHistoryEntry = active ? get().filePreviewHistory.find((entry) => entry.path === active.path) : null
    await window.electronAPI.clearFilePreviewHistory()
    set({
      filePreviewHistory: active
        ? [
            activeHistoryEntry ?? {
              path: active.path,
              normalizedPath: active.path,
              displayName: active.path.split(/[\\/]/).filter(Boolean).pop() ?? active.path,
              kind: active.kind,
              lastOpenedAt: Date.now(),
              lastKnownMtimeMs: active.mtimeMs,
            },
          ]
        : [],
    })
  },
  removeFilePreviewHistory: async (filePath: string) => {
    const history = await window.electronAPI.removeFilePreviewHistory(filePath)
    set({
      filePreviewHistory: history,
      ...(get().filePreviewActive?.path === filePath
        ? {
            filePreviewActive: null,
            filePreviewValue: '',
            filePreviewMode: 'preview',
            filePreviewDirty: false,
            filePreviewCompatibility: null,
            filePreviewComplexity: null,
            filePreviewConflict: false,
            filePreviewError: null,
          }
        : {}),
    })
  },
})
