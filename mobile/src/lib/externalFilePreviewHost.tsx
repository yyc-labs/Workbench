import { Capacitor } from '@capacitor/core'
import { useCallback, useMemo, useRef } from 'react'
import { extensionOf, type BinaryContent, type FilePreviewServices, type PreviewFile, resolveViewer, type TextChunk } from 'workbench-file-preview'
import type { ExternalFileEntry } from '../services/external-files'
import { formatBytes } from './format'
import { highlightCode } from './highlight'
import { useColorScheme } from './useColorScheme'

/** 文本分页：与远程协议同一量级，预览面板底部「加载更多」按块续取。 */
const TEXT_PAGE_CHARS = 48 * 1024
/** 本地文本整篇解码上限：再大就先拒绝，避免一次把几十 MB 复制成字符串。 */
const TEXT_MAX_BYTES = 4 * 1024 * 1024
/** 图片/PDF 与远程通道对齐。 */
const BINARY_MAX_BYTES = 8 * 1024 * 1024
const BINARY_SNIFF_BYTES = 8 * 1024

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
}

/** 部分系统提供方给的文件名没有后缀：用「打开方式」带的 MIME 兜底推断高亮语言。 */
const MIME_LANGUAGE: Record<string, string> = {
  'text/markdown': 'markdown',
  'text/x-markdown': 'markdown',
  'application/json': 'json',
  'application/ld+json': 'json',
  'application/javascript': 'javascript',
  'application/x-javascript': 'javascript',
  'text/javascript': 'javascript',
  'application/typescript': 'typescript',
  'text/typescript': 'typescript',
  'text/x-typescript': 'typescript',
  'application/xml': 'xml',
  'text/xml': 'xml',
  'application/x-yaml': 'yaml',
  'text/yaml': 'yaml',
  'application/toml': 'toml',
  'application/x-sh': 'bash',
  'application/x-shellscript': 'bash',
  'application/sql': 'sql',
  'text/x-python': 'python',
  'text/x-java-source': 'java',
  'text/x-csrc': 'c',
  'text/x-c++src': 'cpp',
  'text/x-csharp': 'csharp',
  'text/x-go': 'go',
  'text/x-rust': 'rust',
  'text/x-ruby': 'ruby',
  'text/x-php': 'php',
  'text/x-swift': 'swift',
  'text/x-kotlin': 'kotlin',
}

function inferPreviewLanguage(entry: ExternalFileEntry): string {
  const extension = extensionOf(entry.name).replace('.', '')
  if (extension) return extension
  return MIME_LANGUAGE[entry.mimeType.toLowerCase()] ?? 'text'
}

type LoadedBytes = { bytes: Uint8Array; mimeType: string }

export type ExternalPreviewSource = {
  entry: ExternalFileEntry
  /** Web 调试下刚选择的文件：没有原生缓存路径时直接读内存。 */
  file?: File | null
}

export function externalPreviewFile(entry: ExternalFileEntry): PreviewFile {
  const resolution = resolveViewer({ path: entry.name, kind: 'code', language: inferPreviewLanguage(entry) })
  const subtitle = entry.error ? '本机文件 · 无法预览' : `本机文件${entry.size > 0 ? ` · ${formatBytes(entry.size)}` : ''}`
  return {
    path: entry.name,
    name: entry.name,
    subtitle,
    kind: resolution.kind,
    language: resolution.language,
    size: entry.size,
  }
}

function resolveMimeType(entry: ExternalFileEntry, file?: File | null): string {
  if (entry.mimeType && entry.mimeType !== 'application/octet-stream') return entry.mimeType
  if (file?.type && file.type !== 'application/octet-stream') return file.type
  return MIME_BY_EXTENSION[extensionOf(entry.name)] ?? entry.mimeType ?? 'application/octet-stream'
}

function looksBinary(bytes: Uint8Array): boolean {
  const length = Math.min(bytes.length, BINARY_SNIFF_BYTES)
  for (let index = 0; index < length; index += 1) {
    if (bytes[index] === 0) return true
  }
  return false
}

/**
 * 外部文件预览的宿主能力：从原生缓存副本（或 Web 调试时的内存 File）读字节。
 *
 * 不提供 `resolveAssetUrl` / `onOpenFile`：外部文件没有项目根，Markdown 内相对链接
 * 一律显示占位，避免误跳到同名项目文件。
 */
export function useExternalFilePreviewServices({ entry, file }: ExternalPreviewSource): FilePreviewServices {
  const theme = useColorScheme()
  const cacheRef = useRef<{ key: string; promise: Promise<LoadedBytes> } | null>(null)
  const textRef = useRef<{ key: string; text: string } | null>(null)
  const key = `${entry.id}:${entry.path}:${entry.openedAt}`

  const loadBytes = useCallback(async (): Promise<LoadedBytes> => {
    if (cacheRef.current?.key === key) return cacheRef.current.promise
    const promise = (async (): Promise<LoadedBytes> => {
      if (entry.error) throw new Error(entry.error === 'size-limit' ? 'size-limit' : '文件已失效，可能已被系统清理。')
      if (file) {
        const buffer = await file.arrayBuffer()
        return { bytes: new Uint8Array(buffer), mimeType: resolveMimeType(entry, file) }
      }
      if (!entry.path) throw new Error('文件已失效，可能已被系统清理。')
      let response: Response
      try {
        response = await fetch(Capacitor.convertFileSrc(entry.path), { cache: 'no-store' })
      } catch {
        throw new Error('文件已失效，可能已被系统清理。')
      }
      if (!response.ok) throw new Error('文件已失效，可能已被系统清理。')
      const buffer = await response.arrayBuffer()
      return { bytes: new Uint8Array(buffer), mimeType: resolveMimeType(entry) }
    })()
    cacheRef.current = { key, promise }
    // 读失败不缓存，下一次重试还能重新发请求。
    promise.catch(() => {
      if (cacheRef.current?.key === key) cacheRef.current = null
    })
    return promise
  }, [entry, file, key])

  const readText = useCallback(
    async (_path: string, offset = 0): Promise<TextChunk> => {
      if (entry.size > TEXT_MAX_BYTES) throw new Error('size-limit')
      const { bytes } = await loadBytes()
      if (bytes.byteLength > TEXT_MAX_BYTES) throw new Error('size-limit')
      if (looksBinary(bytes)) throw new Error('binary-preview')
      let text: string
      if (textRef.current?.key === key) {
        text = textRef.current.text
      } else {
        text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '')
        textRef.current = { key, text }
      }
      const start = Math.max(0, offset)
      const end = Math.min(text.length, start + TEXT_PAGE_CHARS)
      const language = inferPreviewLanguage(entry)
      return {
        content: text.slice(start, end),
        truncated: end < text.length,
        nextOffset: end < text.length ? end : null,
        rev: key,
        language,
        kind: resolveViewer({ path: entry.name, kind: 'code', language }).kind,
        size: bytes.byteLength,
      }
    },
    [entry, key, loadBytes],
  )

  return useMemo<FilePreviewServices>(
    () => ({
      t: (key) => key,
      theme,
      readText,
      readBinary: async (): Promise<BinaryContent> => {
        if (entry.size > BINARY_MAX_BYTES) throw new Error('size-limit')
        const { bytes, mimeType } = await loadBytes()
        if (bytes.byteLength > BINARY_MAX_BYTES) throw new Error('size-limit')
        return { bytes, mimeType }
      },
      resolveAssetUrl: async () => null,
      onOpenExternal: (url: string) => {
        window.open(url, '_blank', 'noreferrer,noopener')
      },
      highlightCode,
    }),
    [loadBytes, readText, theme],
  )
}
