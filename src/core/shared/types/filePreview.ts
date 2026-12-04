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
  /** 原始字节（结构化克隆传输，不走 base64，避免 1.33 倍膨胀与多份字符串副本）。 */
  bytes: Uint8Array
  mimeType: string
  size: number
  mtimeMs: number
}

/**
 * 媒体预览的流式地址：主进程只签发一个 `yyc-file://` 令牌 URL，
 * renderer 把它交给 <img>/<video>/<audio> 按需取字节（支持 Range），不再整读进内存。
 */
export type FilePreviewStreamResult = {
  url: string
  path: string
  kind: FilePreviewKind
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
