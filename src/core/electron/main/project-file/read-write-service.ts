import { promises as fs } from 'node:fs'
import path from 'node:path'
import { shell } from 'electron'
import type { FilePreviewStreamResult, ProjectFileReadResult, ProjectFileStatResult, ProjectFileUnsupportedReason, ProjectFileWriteImageResult, ProjectFileWriteResult } from '../../../shared/types'
import { DEFAULT_AUDIO_PREVIEW_LIMIT_MB, DEFAULT_IMAGE_PREVIEW_LIMIT_MB, DEFAULT_PDF_PREVIEW_LIMIT_MB, DEFAULT_VIDEO_PREVIEW_LIMIT_MB, loadConfig } from '../config'
import { authorizeFileStreamPath } from '../file-preview/file-stream-protocol'
import { toHostAccessiblePath } from '../host-path'
import { wslBridge } from '../wsl-bridge'
import {
  containsBinaryNullByte,
  ensureWithinRoot,
  inferLanguageFromPath,
  inferPreviewKindFromPath,
  isLikelyBinaryByExtension,
  MAX_TEXT_FILE_SIZE,
  mimeTypeFromPreviewPath,
  normalizeImageExtension,
  normalizeRelativeInput,
  openValidatedFileHandle,
  ProjectFileServiceError,
  resolveRoot,
  toPosixRelativePath,
  validateRelativePathLooksSafe,
} from './shared'

function toUnsupportedReadResult(relativePath: string, stat: { size: number; mtimeMs: number }, unsupportedReason: ProjectFileUnsupportedReason = 'unsupported-kind'): ProjectFileReadResult {
  return {
    relativePath,
    content: '',
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    language: inferLanguageFromPath(relativePath),
    encoding: 'utf-8',
    kind: 'unsupported',
    unsupportedReason,
  }
}

type BinaryPreviewKind = 'image' | 'pdf' | 'video' | 'audio'

/** 各二进制预览类型的单文件上限（设置页可分别调整，主进程按当前配置动态生效）。 */
function binaryPreviewLimitBytes(kind: BinaryPreviewKind): number {
  const config = loadConfig()
  const limitMb =
    kind === 'image' ? (config.imagePreviewLimitMb ?? DEFAULT_IMAGE_PREVIEW_LIMIT_MB) : kind === 'pdf' ? (config.pdfPreviewLimitMb ?? DEFAULT_PDF_PREVIEW_LIMIT_MB) : kind === 'video' ? (config.videoPreviewLimitMb ?? DEFAULT_VIDEO_PREVIEW_LIMIT_MB) : (config.audioPreviewLimitMb ?? DEFAULT_AUDIO_PREVIEW_LIMIT_MB)
  return limitMb * 1024 * 1024
}

function isBinaryPreviewKind(kind: string): kind is BinaryPreviewKind {
  return kind === 'image' || kind === 'pdf' || kind === 'video' || kind === 'audio'
}

export async function readProjectFile(projectPath: string, relativePath: string): Promise<ProjectFileReadResult> {
  const opened = await openValidatedFileHandle(projectPath, relativePath)
  const { fileHandle, stat, normalizedRelativePath } = opened

  try {
    const kind = inferPreviewKindFromPath(normalizedRelativePath)

    if (kind === 'unsupported') {
      return toUnsupportedReadResult(normalizedRelativePath, stat)
    }

    if (kind === 'docx') {
      // docx 预览有两条路径（快速预览按需经 readDocxSource 读取；精准渲染在主进程转换），
      // 读取链路只返回 kind 供 renderer 分流，不把源文件读成 base64；
      // 源文件上限由读取/转换服务按 docxPreviewLimitMb 执行。
      return {
        relativePath: normalizedRelativePath,
        content: '',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        language: inferLanguageFromPath(normalizedRelativePath),
        encoding: 'base64',
        kind,
        mimeType: mimeTypeFromPreviewPath(normalizedRelativePath),
      }
    }

    if (isBinaryPreviewKind(kind)) {
      // 二进制预览不再整读正文：图片/音视频走 `yyc-file` 流式协议，PDF 走字节 IPC，
      // 这里只做归属与大小校验并返回元信息（以前会把整个文件读成 base64 再跨 IPC 传输）。
      if (stat.size > binaryPreviewLimitBytes(kind)) {
        return toUnsupportedReadResult(normalizedRelativePath, stat, 'size-limit')
      }
      return {
        relativePath: normalizedRelativePath,
        content: '',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        language: inferLanguageFromPath(normalizedRelativePath),
        encoding: 'base64',
        kind,
        mimeType: mimeTypeFromPreviewPath(normalizedRelativePath),
      }
    }

    if (isLikelyBinaryByExtension(normalizedRelativePath)) {
      return toUnsupportedReadResult(normalizedRelativePath, stat)
    }

    if (stat.size > MAX_TEXT_FILE_SIZE) {
      return toUnsupportedReadResult(normalizedRelativePath, stat)
    }

    const hasNullByte = await containsBinaryNullByte(fileHandle)
    if (hasNullByte) {
      return toUnsupportedReadResult(normalizedRelativePath, stat)
    }

    // 剥掉 UTF-8 BOM（U+FEFF），否则 Monaco 会把它渲染成可见的零宽字符。
    const rawContent = await fileHandle.readFile({ encoding: 'utf-8' })
    const content = rawContent.charCodeAt(0) === 0xfeff ? rawContent.slice(1) : rawContent
    return {
      relativePath: normalizedRelativePath,
      content,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      language: inferLanguageFromPath(normalizedRelativePath),
      encoding: 'utf-8',
      kind,
    }
  } finally {
    await fileHandle.close().catch(() => undefined)
  }
}

/**
 * 图片/音视频预览：签发 `yyc-file` 流式 URL（支持 Range）。
 * 路径归属与大小校验沿用 openValidatedFileHandle / 设置页限额，主进程不再把整个文件读进内存。
 */
export async function prepareProjectFileBinaryStream(projectPath: string, relativePath: string): Promise<FilePreviewStreamResult> {
  const opened = await openValidatedFileHandle(projectPath, relativePath)
  const { fileHandle, stat, normalizedRelativePath, targetRealPath } = opened
  try {
    const kind = inferPreviewKindFromPath(normalizedRelativePath)
    if (kind !== 'image' && kind !== 'video' && kind !== 'audio') {
      throw new ProjectFileServiceError('Only image, audio and video previews can be streamed.')
    }
    if (stat.size > binaryPreviewLimitBytes(kind)) {
      throw new ProjectFileServiceError('File exceeds the configured preview size limit.')
    }
    return await authorizeFileStreamPath(targetRealPath, kind, mimeTypeFromPreviewPath(normalizedRelativePath))
  } finally {
    await fileHandle.close().catch(() => undefined)
  }
}

/**
 * PDF 预览：pdfjs 必须拿到完整字节，这里走字节级 IPC（结构化克隆），
 * 不再经过 base64 编码与解码两轮膨胀。
 */
export async function readProjectFileBinaryBytes(projectPath: string, relativePath: string): Promise<{ bytes: Uint8Array; mimeType: string; size: number; mtimeMs: number }> {
  const opened = await openValidatedFileHandle(projectPath, relativePath)
  const { fileHandle, stat, normalizedRelativePath } = opened
  try {
    const kind = inferPreviewKindFromPath(normalizedRelativePath)
    if (kind !== 'pdf') throw new ProjectFileServiceError('Only PDF previews are read as bytes.')
    if (stat.size > binaryPreviewLimitBytes(kind)) throw new ProjectFileServiceError('File exceeds the configured preview size limit.')
    const buffer = await fileHandle.readFile()
    return { bytes: new Uint8Array(buffer), mimeType: mimeTypeFromPreviewPath(normalizedRelativePath), size: stat.size, mtimeMs: stat.mtimeMs }
  } finally {
    await fileHandle.close().catch(() => undefined)
  }
}

export async function statProjectFile(projectPath: string, relativePath: string): Promise<ProjectFileStatResult> {
  const opened = await openValidatedFileHandle(projectPath, relativePath)
  const { fileHandle, stat, normalizedRelativePath } = opened

  try {
    return {
      relativePath: normalizedRelativePath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    }
  } finally {
    await fileHandle.close().catch(() => undefined)
  }
}

export async function writeProjectFile(projectPath: string, relativePath: string, content: string, expectedMtimeMs?: number): Promise<ProjectFileWriteResult> {
  const opened = await openValidatedFileHandle(projectPath, relativePath)
  const { fileHandle, stat, rootRealPath, targetRealPath, normalizedRelativePath } = opened

  try {
    if (isLikelyBinaryByExtension(normalizedRelativePath)) {
      throw new ProjectFileServiceError('Cannot write binary file.')
    }

    const nextSize = Buffer.byteLength(content, 'utf-8')
    if (nextSize > MAX_TEXT_FILE_SIZE) {
      throw new ProjectFileServiceError(`File is too large. Limit is ${MAX_TEXT_FILE_SIZE} bytes.`)
    }

    if (typeof expectedMtimeMs === 'number') {
      const currentMtimeMs = stat.mtimeMs
      if (Math.abs(currentMtimeMs - expectedMtimeMs) > 0.001) {
        throw new ProjectFileServiceError('File has changed on disk. Please reload before saving.')
      }
    }

    // 原文件若带 UTF-8 BOM，写回时保留，避免仅因编辑保存就悄悄改掉文件字节。
    const bomProbe = Buffer.alloc(3)
    const { bytesRead } = await fileHandle.read(bomProbe, 0, 3, 0)
    const hadUtf8Bom = bytesRead === 3 && bomProbe[0] === 0xef && bomProbe[1] === 0xbb && bomProbe[2] === 0xbf

    await fileHandle.close()

    const nextContent = hadUtf8Bom ? `\uFEFF${content}` : content

    const writeTargetPath = path.resolve(rootRealPath, normalizedRelativePath)
    const writeTargetRealPath = await fs.realpath(writeTargetPath)
    if (writeTargetRealPath !== targetRealPath) {
      throw new ProjectFileServiceError('File target changed unexpectedly. Please retry.')
    }
    ensureWithinRoot(rootRealPath, writeTargetRealPath)

    try {
      await fs.writeFile(writeTargetRealPath, nextContent, { encoding: 'utf-8' })
    } catch (error) {
      // Windows 只读属性下写打开报 EPERM，POSIX 权限不足报 EACCES：access(W_OK) 同样失败时
      // 转换为可读的只读/权限提示，避免把裸的 "EPERM: operation not permitted" 直接抛给用户。
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'EPERM' || code === 'EACCES') {
        const writeAllowed = await fs.access(writeTargetRealPath, fs.constants.W_OK).then(
          () => true,
          () => false,
        )
        if (!writeAllowed) {
          throw new ProjectFileServiceError('File is read-only. Clear the read-only attribute (or check write permission) and retry.')
        }
      }
      throw error
    }
    const afterStat = await fs.stat(writeTargetRealPath)

    return {
      relativePath: normalizedRelativePath,
      size: Buffer.byteLength(nextContent, 'utf-8'),
      mtimeMs: afterStat.mtimeMs,
    }
  } catch (error) {
    await fileHandle.close().catch(() => undefined)
    throw error
  }
}

/** Agent 新建文件：目录不存在时递归创建，但目标已存在即失败（flag wx），避免覆盖用户文件。 */
export async function createProjectFile(projectPath: string, relativePath: string, content: string): Promise<ProjectFileWriteResult> {
  const rootRealPath = await resolveRoot(projectPath)
  const normalizedRelativePath = normalizeRelativeInput(relativePath)
  validateRelativePathLooksSafe(normalizedRelativePath)
  if (isLikelyBinaryByExtension(normalizedRelativePath)) {
    throw new ProjectFileServiceError('Cannot create binary file.')
  }
  const nextSize = Buffer.byteLength(content, 'utf-8')
  if (nextSize > MAX_TEXT_FILE_SIZE) {
    throw new ProjectFileServiceError(`File is too large. Limit is ${MAX_TEXT_FILE_SIZE} bytes.`)
  }

  const targetPath = path.resolve(rootRealPath, normalizedRelativePath)
  ensureWithinRoot(rootRealPath, targetPath)
  await fs.mkdir(path.dirname(targetPath), { recursive: true })
  const directoryRealPath = await fs.realpath(path.dirname(targetPath))
  ensureWithinRoot(rootRealPath, directoryRealPath)
  const targetRealPath = path.join(directoryRealPath, path.basename(targetPath))
  ensureWithinRoot(rootRealPath, targetRealPath)

  try {
    await fs.writeFile(targetRealPath, content, { encoding: 'utf-8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') {
      throw new ProjectFileServiceError('File already exists. Read it first and use overwrite mode.')
    }
    throw error
  }
  const stat = await fs.stat(targetRealPath)
  return {
    relativePath: toPosixRelativePath(path.relative(rootRealPath, targetRealPath)),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  }
}

/** 撤销 Agent 新建文件时使用：只删除项目根内的普通文件。 */
export async function deleteProjectFile(projectPath: string, relativePath: string): Promise<void> {
  const rootRealPath = await resolveRoot(projectPath)
  const normalizedRelativePath = normalizeRelativeInput(relativePath)
  validateRelativePathLooksSafe(normalizedRelativePath)
  const targetRealPath = await fs.realpath(path.resolve(rootRealPath, normalizedRelativePath))
  ensureWithinRoot(rootRealPath, targetRealPath)
  const stat = await fs.stat(targetRealPath)
  if (!stat.isFile()) {
    throw new ProjectFileServiceError('Selected path is not a regular file.')
  }
  await fs.unlink(targetRealPath)
}

export async function writeProjectImageFile(projectPath: string, targetDirectoryRelativePath: string, extension: string, dataBase64: string): Promise<ProjectFileWriteImageResult> {
  const rootRealPath = await resolveRoot(projectPath)
  const normalizedTargetDirectory = normalizeRelativeInput(targetDirectoryRelativePath)
  validateRelativePathLooksSafe(normalizedTargetDirectory)

  const targetDirectoryPath = path.resolve(rootRealPath, normalizedTargetDirectory)
  ensureWithinRoot(rootRealPath, targetDirectoryPath)

  await fs.mkdir(targetDirectoryPath, { recursive: true })

  const directoryRealPath = await fs.realpath(targetDirectoryPath)
  ensureWithinRoot(rootRealPath, directoryRealPath)

  let dataBuffer: Buffer
  try {
    dataBuffer = Buffer.from(dataBase64, 'base64')
  } catch {
    throw new ProjectFileServiceError('Invalid image payload.')
  }

  if (!dataBuffer.length) {
    throw new ProjectFileServiceError('Image payload is empty.')
  }

  const normalizedExtension = normalizeImageExtension(extension)
  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${normalizedExtension}`
  const filePath = path.join(directoryRealPath, fileName)
  await fs.writeFile(filePath, dataBuffer)
  const stat = await fs.stat(filePath)

  const relativePath = toPosixRelativePath(path.relative(rootRealPath, filePath))
  if (!relativePath || relativePath.startsWith('..') || path.posix.isAbsolute(relativePath)) {
    throw new ProjectFileServiceError('Failed to resolve image path within project root.')
  }

  return {
    relativePath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  }
}

function resolvePathForCurrentHost(pathValue: string): string {
  const trimmed = pathValue.trim()
  if (!trimmed) return ''

  if (process.platform === 'win32') {
    return toHostAccessiblePath(trimmed)
  }

  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return wslBridge.toWslPath(trimmed)
  }

  return trimmed
}

export async function openProjectFileInSystem(projectPath: string, relativePath: string): Promise<{ ok: boolean; error?: string }> {
  const opened = await openValidatedFileHandle(projectPath, relativePath)
  const { fileHandle, targetRealPath } = opened

  try {
    const resolved = resolvePathForCurrentHost(targetRealPath)
    if (!resolved) {
      return { ok: false, error: 'Failed to resolve file path for current host.' }
    }
    const error = await shell.openPath(resolved)
    if (error) {
      return { ok: false, error }
    }
    return { ok: true }
  } finally {
    await fileHandle.close().catch(() => undefined)
  }
}

/** 在系统文件管理器中打开并选中该文件（如 Windows 资源管理器），供只读提示等场景让用户自行处理文件属性。 */
export async function revealProjectFileInFileManager(projectPath: string, relativePath: string): Promise<{ ok: boolean; error?: string }> {
  const rootRealPath = await resolveRoot(projectPath)
  const normalizedRelativePath = normalizeRelativeInput(relativePath)
  validateRelativePathLooksSafe(normalizedRelativePath)
  const targetRealPath = await fs.realpath(path.resolve(rootRealPath, normalizedRelativePath))
  ensureWithinRoot(rootRealPath, targetRealPath)

  const resolved = resolvePathForCurrentHost(targetRealPath)
  if (!resolved) {
    return { ok: false, error: 'Failed to resolve file path for current host.' }
  }
  shell.showItemInFolder(resolved)
  return { ok: true }
}
