import { useCallback, useMemo } from 'react'
import type { BinaryContent, FilePreviewServices, TextChunk } from 'workbench-file-preview'
import type { CachedFileContent } from '../services/local-store/types'
import type { RemoteClient } from '../services/remote-client/client'
import { highlightCode } from './highlight'
import { useColorScheme } from './useColorScheme'

/**
 * 把共享预览组件需要的宿主能力接到手机上。
 *
 * 分工：共享包只认 `FilePreviewServices` 这组函数，不知道「远程网关 / SQLite 缓存 / 分块协议」
 * 的存在；手机上这些能力分别来自 `RemoteClient` 与本地文件缓存，在这里注入。
 */

/** 与 `remote-files-service.ts` 的 `REMOTE_FILES_BYTES_MAX_CHUNK` 对齐（单帧 64KB 的预算）。 */
const BINARY_CHUNK_BYTES = 32 * 1024
/** Markdown 里的行内图片按 data URL 内联，超过这个体积就放弃（手机上没必要为大图付内存）。 */
const INLINE_IMAGE_MAX_BYTES = 4 * 1024 * 1024

type RemoteTextResult = {
  path: string
  rev: string
  mtimeMs: number
  size: number
  language: string
  kind: string
  content: string
  truncated: boolean
  nextOffset: number | null
  unsupportedReason?: string
}

type RemoteBytesResult = {
  path: string
  rev: string
  size: number
  kind: string
  mimeType: string
  offset: number
  data: string
  nextOffset: number | null
  unsupportedReason?: string
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function joinBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return merged
}

export type FilePreviewHostOptions = {
  client: RemoteClient
  projectId: string
  /** 离线时只回本地缓存，不发请求。 */
  offline: boolean
  /** 本地缓存的正文（离线预览与首屏秒开）。 */
  readCachedText?: (path: string) => CachedFileContent | null
  /** 联网读到正文后回写缓存，供下次离线查看。 */
  writeCachedText?: (path: string, content: CachedFileContent) => void
  /** 打开项目内另一个文件（Markdown 相对链接）。 */
  onOpenFile?: (path: string) => void
}

export function useFilePreviewServices(options: FilePreviewHostOptions): FilePreviewServices {
  const { client, projectId, offline, readCachedText, writeCachedText, onOpenFile } = options
  const theme = useColorScheme()

  const readText = useCallback(
    async (path: string, offset = 0): Promise<TextChunk> => {
      if (offline) {
        const cached = readCachedText?.(path)
        if (cached) {
          return { content: offset > 0 ? '' : cached.content, truncated: cached.truncated, nextOffset: offset > 0 ? null : cached.nextOffset, rev: cached.rev, language: cached.language, kind: cached.kind, size: cached.size }
        }
        throw new Error('离线：这个文件没有本地缓存，连接电脑后才能查看。')
      }
      const result = (await client.request('project.files.read', { projectId, path, offset })) as RemoteTextResult
      if (result.unsupportedReason) throw new Error(result.unsupportedReason)
      // 只有第一段（offset 0）覆盖缓存：续拉的片段拼在内存里，不反复写库。
      if (offset === 0 && writeCachedText) {
        writeCachedText(path, {
          rev: result.rev,
          content: result.content,
          language: result.language,
          kind: result.kind,
          size: result.size,
          mtimeMs: result.mtimeMs,
          truncated: result.truncated,
          nextOffset: result.nextOffset,
          updatedAt: Date.now(),
        })
      }
      return {
        content: result.content,
        truncated: result.truncated,
        nextOffset: result.nextOffset,
        rev: result.rev,
        language: result.language,
        kind: result.kind,
        size: result.size,
      }
    },
    [client, offline, projectId, readCachedText, writeCachedText],
  )

  const readBytes = useCallback(
    async (path: string, onProgress?: (loaded: number, total: number) => void): Promise<{ bytes: Uint8Array; mimeType: string; size: number }> => {
      if (offline) throw new Error('离线：二进制预览需要连接电脑。')
      const chunks: Uint8Array[] = []
      let offset = 0
      let total = 0
      let mimeType = 'application/octet-stream'
      // 顺序拉取：协议是「一问一答」的帧模型，并发拉块只会制造乱序拼接的麻烦。
      for (;;) {
        const result = (await client.request('project.files.readBytes', { projectId, path, offset, maxBytes: BINARY_CHUNK_BYTES })) as RemoteBytesResult
        if (result.unsupportedReason) {
          // viewer 通过 message 关键字区分「太大」与「类型不支持」，与协议 reason 保持一致。
          throw new Error(result.unsupportedReason)
        }
        mimeType = result.mimeType || mimeType
        total = result.size
        const bytes = base64ToBytes(result.data)
        chunks.push(bytes)
        offset = result.nextOffset ?? offset + bytes.length
        onProgress?.(offset, total)
        if (result.nextOffset === null) break
        // 服务端回空块 = 没有更多内容，避免在异常情况下死循环。
        if (bytes.length === 0) break
      }
      return { bytes: joinBytes(chunks, total), mimeType, size: total }
    },
    [client, offline, projectId],
  )

  const resolveAssetUrl = useCallback(
    async (path: string): Promise<string | null> => {
      if (offline) return null
      try {
        const content = await readBytes(path)
        if (content.bytes.length > INLINE_IMAGE_MAX_BYTES) return null
        let binary = ''
        const chunkSize = 0x8000
        for (let index = 0; index < content.bytes.length; index += chunkSize) {
          binary += String.fromCharCode(...content.bytes.subarray(index, index + chunkSize))
        }
        return `data:${content.mimeType || 'image/png'};base64,${btoa(binary)}`
      } catch {
        return null
      }
    },
    [offline, readBytes],
  )

  return useMemo<FilePreviewServices>(
    () => ({
      t: (key) => key,
      theme,
      readText,
      readBinary: async (path: string, onProgress?: (loaded: number, total: number) => void): Promise<BinaryContent> => {
        const content = await readBytes(path, onProgress)
        return { bytes: content.bytes, mimeType: content.mimeType }
      },
      resolveAssetUrl,
      onOpenFile,
      onOpenExternal: (url: string) => {
        window.open(url, '_blank', 'noreferrer,noopener')
      },
      highlightCode,
    }),
    [onOpenFile, readBytes, readText, resolveAssetUrl, theme],
  )
}
