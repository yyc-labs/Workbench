import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { classifyFilePreviewPath } from '../../../shared/filePreviewRules'
import type { FilePreviewKind } from '../../../shared/types'

export const FILE_PREVIEW_MAX_TEXT_SIZE = 4 * 1024 * 1024
export const FILE_PREVIEW_MAX_DOCUMENT_SIZE = 32 * 1024 * 1024
export const FILE_PREVIEW_MAX_MEDIA_SIZE = 64 * 1024 * 1024

export function normalizeFilePreviewPath(filePath: string): string {
  if (process.platform === 'win32') return path.resolve(filePath).toLowerCase()
  return path.resolve(filePath)
}

export function filePreviewKindOfPath(filePath: string): FilePreviewKind | null {
  return classifyFilePreviewPath(filePath)
}

export function maxFileSizeForKind(kind: FilePreviewKind): number {
  if (kind === 'video' || kind === 'audio') return FILE_PREVIEW_MAX_MEDIA_SIZE
  if (kind === 'image' || kind === 'pdf') return FILE_PREVIEW_MAX_DOCUMENT_SIZE
  return FILE_PREVIEW_MAX_TEXT_SIZE
}

export type FilePreviewTarget = {
  resolved: string
  /** 无后缀白名单命中的文件返回 null，由预览页展示「暂不支持预览」。 */
  kind: FilePreviewKind | null
}

/** 只做路径与文件类型解析：任何普通文件（含不支持预览的类型）都能通过。 */
export async function resolveFilePreviewTarget(filePath: string): Promise<FilePreviewTarget> {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new Error('File preview path must be absolute.')
  const resolved = await realpath(path.resolve(filePath))
  const stats = await lstat(resolved)
  if (!stats.isFile()) throw new Error('File preview path is not a regular file.')
  return { resolved, kind: filePreviewKindOfPath(resolved) }
}

export async function resolveFilePreviewPath(filePath: string): Promise<{ resolved: string; kind: FilePreviewKind }> {
  const target = await resolveFilePreviewTarget(filePath)
  if (!target.kind) throw new Error('This file type has no preview available.')
  return { resolved: target.resolved, kind: target.kind }
}
