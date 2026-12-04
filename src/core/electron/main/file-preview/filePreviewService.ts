import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type BrowserWindow, dialog, type OpenDialogOptions, shell } from 'electron'
import { FILE_PREVIEW_EXTENSION_GROUPS, FILE_PREVIEW_TEXT_KINDS } from '../../../shared/filePreviewRules'
import type { FilePreviewBinaryReadResult, FilePreviewHistoryEntry, FilePreviewKind, FilePreviewReadResult, FilePreviewStreamResult, FilePreviewWriteResult } from '../../../shared/types'
import { authorizeFileStreamPath } from './file-stream-protocol'
import { maxFileSizeForKind, normalizeFilePreviewPath, resolveFilePreviewPath, resolveFilePreviewTarget } from './filePreviewExtensions'
import type { FilePreviewRepository } from './filePreviewRepository'

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
}

function mimeTypeForPath(filePath: string, kind: FilePreviewKind): string {
  const ext = path.extname(filePath).toLowerCase()
  const known = MIME_BY_EXTENSION[ext]
  if (known) return known
  if (kind === 'video') return 'video/mp4'
  if (kind === 'audio') return 'audio/mpeg'
  return 'application/octet-stream'
}

export class FilePreviewService {
  constructor(
    private readonly repository: FilePreviewRepository,
    private readonly getWindow: () => BrowserWindow | null,
  ) {}

  async select(): Promise<string | null> {
    const options: OpenDialogOptions = {
      properties: ['openFile'],
      filters: FILE_PREVIEW_EXTENSION_GROUPS.map((group) => ({ name: group.name, extensions: group.extensions.map((ext) => ext.replace(/^\./, '')) })),
    }
    const window = this.getWindow()
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  }

  async read(filePath: string): Promise<FilePreviewReadResult> {
    const target = await resolveFilePreviewTarget(filePath)
    const resolved = target.resolved
    // 白名单外仍按普通文件打开预览页，由页面展示「暂不支持预览」+ 系统打开入口。
    const kind: FilePreviewKind = target.kind ?? 'unsupported'
    const fileStats = await stat(resolved)
    if (kind !== 'unsupported' && kind !== 'docx') {
      const limit = maxFileSizeForKind(kind)
      if (fileStats.size > limit) throw new Error(`File exceeds the ${Math.round(limit / (1024 * 1024))} MiB preview limit.`)
    }
    let content: string | null = null
    if (FILE_PREVIEW_TEXT_KINDS.has(kind)) {
      const buffer = await readFile(resolved)
      if (buffer.includes(0)) throw new Error('Binary files are not supported for this preview type.')
      content = buffer.toString('utf8').replace(/^\uFEFF/, '')
    }
    const entry: FilePreviewHistoryEntry = {
      path: resolved,
      normalizedPath: normalizeFilePreviewPath(resolved),
      displayName: path.basename(resolved),
      kind,
      lastOpenedAt: Date.now(),
      lastKnownMtimeMs: fileStats.mtimeMs,
    }
    await this.repository.record(entry)
    return { path: resolved, kind, size: fileStats.size, mtimeMs: fileStats.mtimeMs, content }
  }

  async readBinary(filePath: string): Promise<FilePreviewBinaryReadResult> {
    const { resolved, kind } = await resolveFilePreviewPath(filePath)
    if (FILE_PREVIEW_TEXT_KINDS.has(kind) || kind === 'docx') throw new Error('Text previews should use the text read channel.')
    const fileStats = await stat(resolved)
    const limit = maxFileSizeForKind(kind)
    if (fileStats.size > limit) throw new Error(`File exceeds the ${Math.round(limit / (1024 * 1024))} MiB preview limit.`)
    // 直接回原始字节（结构化克隆），不再编码成 base64。
    const buffer = await readFile(resolved)
    return { path: resolved, kind, bytes: new Uint8Array(buffer), mimeType: mimeTypeForPath(resolved, kind), size: fileStats.size, mtimeMs: fileStats.mtimeMs }
  }

  /** 图片/音视频：只发流式 URL，字节由 `yyc-file` 协议按需读取（支持 Range）。 */
  async prepareStream(filePath: string): Promise<FilePreviewStreamResult> {
    const { resolved, kind } = await resolveFilePreviewPath(filePath)
    if (FILE_PREVIEW_TEXT_KINDS.has(kind) || kind === 'docx') throw new Error('Text previews should use the text read channel.')
    const fileStats = await stat(resolved)
    const limit = maxFileSizeForKind(kind)
    if (fileStats.size > limit) throw new Error(`File exceeds the ${Math.round(limit / (1024 * 1024))} MiB preview limit.`)
    return await authorizeFileStreamPath(resolved, kind, mimeTypeForPath(resolved, kind))
  }

  async write(filePath: string, content: string, expectedMtimeMs: number): Promise<FilePreviewWriteResult> {
    const { resolved, kind } = await resolveFilePreviewPath(filePath)
    if (!FILE_PREVIEW_TEXT_KINDS.has(kind)) throw new Error('Only text-based previews can be saved.')
    const currentStats = await stat(resolved)
    if (currentStats.mtimeMs !== expectedMtimeMs) {
      const error = new Error('File was modified externally.') as Error & { code?: string; actualMtimeMs?: number }
      error.code = 'conflict'
      error.actualMtimeMs = currentStats.mtimeMs
      throw error
    }
    const buffer = Buffer.from(content, 'utf8')
    if (buffer.byteLength > maxFileSizeForKind(kind)) throw new Error('Content exceeds the preview size limit.')
    await writeFile(resolved, buffer)
    const nextStats = await stat(resolved)
    return { path: resolved, size: buffer.byteLength, mtimeMs: nextStats.mtimeMs }
  }

  async openInSystem(filePath: string): Promise<boolean> {
    const { resolved } = await resolveFilePreviewTarget(filePath)
    const error = await shell.openPath(resolved)
    return !error
  }

  listHistory(): Promise<FilePreviewHistoryEntry[]> {
    return this.repository.list()
  }

  removeHistory(filePath: string): Promise<FilePreviewHistoryEntry[]> {
    return this.repository.remove(normalizeFilePreviewPath(filePath))
  }

  clearHistory(): Promise<void> {
    return this.repository.clear()
  }
}
