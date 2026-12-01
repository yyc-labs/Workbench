export type FilePreviewKind = 'markdown' | 'text' | 'csv' | 'html' | 'image' | 'pdf' | 'video' | 'audio'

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
