import type { ProjectFileNode } from '../../../shared/types'
import { readProjectFile } from './read-write-service'
import { type RemoteDirectoryEntry, remoteDirectoryRev, remoteFileRev } from './remote-files-rev'
import { inferPreviewKindFromPath, mimeTypeFromPreviewPath, openValidatedFileHandle } from './shared'
import { listProjectDirectoryFiles } from './tree-service'

/**
 * 局域网远程文件浏览的只读适配层（docs/todo/27）。
 *
 * 只做四件事：把既有 `tree-service` / `read-write-service` 的输出裁剪成单帧可传输的形状、
 * 为目录与文件生成 `rev` 指纹、对外提供文本分页读取、以及远程二进制通道：分块 base64，单文件 8MB 上限。
 * **不引入协议类型**：协议 DTO 的映射留在 `remote-gateway` 侧，本域保持与传输层无关。
 */

/** 单目录返回上限：桌面 `MAX_DIRECTORY_ENTRIES = 10_000` 一次性过局域网太大。 */
export const REMOTE_FILES_MAX_DIRECTORY_ENTRIES = 500

/** 单次读取默认/最大字符数：帧上限 64KB，需给信封与 JSON 转义留余量。 */
export const REMOTE_FILES_READ_DEFAULT_CHARS = 24 * 1024
export const REMOTE_FILES_READ_MAX_CHARS = 48 * 1024

/**
 * 远程二进制通道：分块 base64，单文件 8MB 上限。
 *
 * 上限的理由：手机端要把整文件拼进内存再交给 <img>/pdfjs，再大就不是「预览」而是下载了；
 * 分块上限 32KB 的理由：帧上限 64KB，base64 膨胀 4/3（32K → ≈42.7K 字符）还要留信封余量。
 */
export const REMOTE_FILES_MAX_BINARY_BYTES = 8 * 1024 * 1024
export const REMOTE_FILES_BYTES_DEFAULT_CHUNK = 24 * 1024
export const REMOTE_FILES_BYTES_MAX_CHUNK = 32 * 1024

export interface RemoteDirectoryListing {
  projectId: string
  /** null = 项目根。 */
  dir: string | null
  entries: RemoteDirectoryEntry[]
  /** 被单目录上限裁掉的条目数。 */
  skipped: number
  rev: string
}

export interface RemoteFileChunk {
  projectId: string
  path: string
  rev: string
  mtimeMs: number
  size: number
  language: string
  kind: string
  encoding: string
  content: string
  truncated: boolean
  nextOffset: number | null
  unsupportedReason?: string
}

/** 二进制分块结果：字段与 `fileBytesResultSchema` 对齐，gateway 直接透传。 */
export interface RemoteFileBytesChunk {
  projectId: string
  path: string
  rev: string
  mtimeMs: number
  size: number
  kind: string
  mimeType: string
  encoding: 'base64'
  /** 本次实际起始偏移（字节）。 */
  offset: number
  /** 该段字节的 base64；不可传输时为空串。 */
  data: string
  /** 下一段偏移；null = 已取到末尾或本次不可传输。 */
  nextOffset: number | null
  unsupportedReason?: 'binary-preview' | 'size-limit' | 'unsupported-kind'
}

function toRemoteEntry(node: ProjectFileNode): RemoteDirectoryEntry {
  return {
    name: node.name,
    relativePath: node.relativePath,
    kind: node.kind,
    ...(node.isExcluded ? { isExcluded: true } : {}),
  }
}

/** 懒加载单层目录：不做子目录探测，排除项以占位节点返回（与桌面文件树同语义）。 */
export async function listRemoteDirectory(input: { projectId: string; projectPath: string; dir: string | null }): Promise<RemoteDirectoryListing> {
  const tree = await listProjectDirectoryFiles(input.projectPath, input.dir)
  const entries = tree.nodes.slice(0, REMOTE_FILES_MAX_DIRECTORY_ENTRIES).map(toRemoteEntry)
  const trimmed = tree.nodes.length - entries.length
  return {
    projectId: input.projectId,
    dir: tree.directoryRelativePath,
    entries,
    skipped: (tree.skipped.files ?? 0) + (tree.skipped.directories ?? 0) + Math.max(0, trimmed),
    rev: remoteDirectoryRev(entries),
  }
}

function clampReadChars(value: number | undefined): number {
  if (!Number.isFinite(value)) return REMOTE_FILES_READ_DEFAULT_CHARS
  return Math.min(REMOTE_FILES_READ_MAX_CHARS, Math.max(256, Math.floor(value as number)))
}

/**
 * 文本分页读取。
 *
 * 复用桌面 `readProjectFile` 的格式判定与上限（文本 1MB、二进制拒绝），
 * 再按字符窗口切片：单帧装不下 1MB，因此「分页」是协议约束，不是优化项。
 */
export async function readRemoteFileChunk(input: { projectId: string; projectPath: string; path: string; offset?: number; maxChars?: number }): Promise<RemoteFileChunk> {
  const result = await readProjectFile(input.projectPath, input.path)
  const rev = remoteFileRev(result.mtimeMs, result.size)
  const base = {
    projectId: input.projectId,
    path: result.relativePath,
    rev,
    mtimeMs: result.mtimeMs,
    size: result.size,
    language: result.language,
    kind: result.kind,
    encoding: result.encoding,
  }

  if (result.unsupportedReason) {
    return { ...base, content: '', truncated: false, nextOffset: null, unsupportedReason: result.unsupportedReason }
  }

  // 二进制预览类型在桌面走 yyc-file 流式协议；远程 v1 不做传输，只回类型让手机提示去电脑看。
  if (result.encoding === 'base64' || result.content === '') {
    const binaryKind = result.kind === 'image' || result.kind === 'pdf' || result.kind === 'video' || result.kind === 'audio' || result.kind === 'docx'
    return { ...base, content: '', truncated: false, nextOffset: null, ...(binaryKind ? { unsupportedReason: 'binary-preview' } : {}) }
  }

  const offset = Math.max(0, Math.floor(input.offset ?? 0))
  const maxChars = clampReadChars(input.maxChars)
  if (offset >= result.content.length) {
    return { ...base, content: '', truncated: false, nextOffset: null }
  }
  const slice = result.content.slice(offset, offset + maxChars)
  const consumed = offset + slice.length
  return {
    ...base,
    content: slice,
    truncated: consumed < result.content.length,
    nextOffset: consumed < result.content.length ? consumed : null,
  }
}

/** 仅这四类二进制需要原字节：图片/PDF/音视频；其余（docx、压缩包等）继续走桌面自带渲染。 */
const REMOTE_BYTES_KINDS = new Set<string>(['image', 'pdf', 'video', 'audio'])

function clampByteChunk(value: number | undefined): number {
  if (!Number.isFinite(value)) return REMOTE_FILES_BYTES_DEFAULT_CHUNK
  return Math.min(REMOTE_FILES_BYTES_MAX_CHUNK, Math.max(256, Math.floor(value as number)))
}

/**
 * 二进制分页读取（字节口径）。
 *
 * 与文本预览并列而不是复用：文本走 `readProjectFile` 的字符窗口，二进制必须按字节切，
 * 否则非 UTF-8 内容会被解码破坏。路径校验、根内限制、rev 口径全部复用桌面既有实现，
 * 避免远程通道成为绕过 realpath 检查的第二个入口。
 */
export async function readRemoteFileBytesChunk(input: { projectId: string; projectPath: string; path: string; offset?: number; maxBytes?: number }): Promise<RemoteFileBytesChunk> {
  const { fileHandle, stat, normalizedRelativePath } = await openValidatedFileHandle(input.projectPath, input.path)
  try {
    const size = stat.size
    const base: Omit<RemoteFileBytesChunk, 'unsupportedReason'> = {
      projectId: input.projectId,
      path: normalizedRelativePath,
      rev: remoteFileRev(stat.mtimeMs, size),
      mtimeMs: stat.mtimeMs,
      size,
      kind: inferPreviewKindFromPath(normalizedRelativePath),
      mimeType: mimeTypeFromPreviewPath(normalizedRelativePath),
      encoding: 'base64',
      offset: 0,
      data: '',
      nextOffset: null,
    }

    if (!REMOTE_BYTES_KINDS.has(base.kind)) {
      return { ...base, unsupportedReason: 'unsupported-kind' }
    }

    if (size > REMOTE_FILES_MAX_BINARY_BYTES) {
      return { ...base, unsupportedReason: 'size-limit' }
    }

    const offset = Math.max(0, Math.floor(input.offset ?? 0))
    // 起点已到末尾（或越界）时不读盘：回空块 + nextOffset null，客户端自然停止循环。
    if (offset >= size) {
      return { ...base, offset, nextOffset: null }
    }

    const length = Math.min(clampByteChunk(input.maxBytes), size - offset)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await fileHandle.read(buffer, 0, length, offset)
    const consumed = offset + bytesRead
    return {
      ...base,
      offset,
      data: buffer.subarray(0, bytesRead).toString('base64'),
      nextOffset: consumed < size ? consumed : null,
    }
  } finally {
    await fileHandle.close().catch(() => undefined)
  }
}
