export type FilePreviewKind = 'markdown' | 'text' | 'csv' | 'html' | 'docx' | 'image' | 'pdf' | 'video' | 'audio' | 'unsupported'

/** 全局拖放分流：按文件系统类型（而不是后缀）把落点分成可预览文件和项目目录。 */
export type DroppedPathPlan = {
  filePaths: string[]
  directoryPaths: string[]
}

export type FilePreviewHistoryEntry = {
  path: string
  normalizedPath: string
  displayName: string
  kind: FilePreviewKind
  lastOpenedAt: number
  lastKnownMtimeMs?: number
  missing?: boolean
}

export type FilePreviewReadResult = {
  path: string
  kind: FilePreviewKind
  size: number
  mtimeMs: number
  /** 文本类文件携带内容；二进制类（图片/PDF/音视频）为 null，由页面按需走 readBinary。 */
  content: string | null
}

export type FilePreviewBinaryReadResult = {
  path: string
  kind: FilePreviewKind
  base64: string
  mimeType: string
  size: number
  mtimeMs: number
}

export type FilePreviewWriteResult = {
  path: string
  size: number
  mtimeMs: number
}

export type FilePreviewOpenRequest = { path: string }
