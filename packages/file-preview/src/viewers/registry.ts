import type { PreviewFile, PreviewKind } from '../types'

/**
 * 「这个文件用什么 viewer」的唯一判定点。
 *
 * 主进程给的是 `kind`（image/pdf/video/audio/docx/unsupported）+ `language`，
 * 但 `.md` 在主进程那边也是 text/markdown，所以这里再按扩展名补一层：
 * 判定顺序 = 显式 kind → 扩展名 → 语言 → 纯文本兜底。
 */
export function extensionOf(pathValue: string): string {
  const name = pathValue.split('/').pop() ?? pathValue
  const dotIndex = name.lastIndexOf('.')
  // `.gitignore` 这类点开头的文件名没有扩展名。
  if (dotIndex <= 0) return ''
  return name.slice(dotIndex).toLowerCase()
}

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdx', '.mdc'])
const CSV_EXTENSIONS = new Set(['.csv', '.tsv'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg'])
const PDF_EXTENSIONS = new Set(['.pdf'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi'])
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus'])
const DOCX_EXTENSIONS = new Set(['.docx'])

export type ViewerResolution = {
  kind: PreviewKind
  /** 代码高亮用的语言标识。 */
  language: string
  /** 是否走二进制读取通道。 */
  binary: boolean
  /** 不可预览的原因 key。 */
  unsupportedKey?: string
}

export function resolveViewer(file: PreviewFile): ViewerResolution {
  const extension = extensionOf(file.path)
  const language = (file.language ?? '').toLowerCase()

  if (file.kind === 'image') return { kind: 'image', language: 'image', binary: true }
  if (file.kind === 'pdf') return { kind: 'pdf', language: 'pdf', binary: true }
  // 音视频暂不做：协议单帧与 8MB 上限决定了手机上只能看短片，拉回来却播不了更费流量，
  // 直接给「去电脑上看」比半成品播放器诚实。
  if (file.kind === 'video') return { kind: 'video', language: 'video', binary: false, unsupportedKey: 'filePreview.unsupported' }
  if (file.kind === 'audio') return { kind: 'audio', language: 'audio', binary: false, unsupportedKey: 'filePreview.unsupported' }
  if (file.kind === 'docx') return { kind: 'docx', language: 'docx', binary: false, unsupportedKey: 'filePreview.unsupported' }
  if (file.kind === 'unsupported') return { kind: 'unsupported', language: language || 'text', binary: false, unsupportedKey: 'filePreview.unsupportedKind' }

  // 远程文件列表只给「file / directory」，类型判定靠扩展名：
  // 二进制通道只对 image/pdf/video/audio 开放，其余一律按文本读。
  if (IMAGE_EXTENSIONS.has(extension)) return { kind: 'image', language: 'image', binary: true }
  if (PDF_EXTENSIONS.has(extension)) return { kind: 'pdf', language: 'pdf', binary: true }
  if (VIDEO_EXTENSIONS.has(extension)) return { kind: 'video', language: 'video', binary: false, unsupportedKey: 'filePreview.unsupported' }
  if (AUDIO_EXTENSIONS.has(extension)) return { kind: 'audio', language: 'audio', binary: false, unsupportedKey: 'filePreview.unsupported' }
  if (DOCX_EXTENSIONS.has(extension)) return { kind: 'docx', language: 'docx', binary: false, unsupportedKey: 'filePreview.unsupported' }

  if (file.kind === 'markdown' || language === 'markdown' || MARKDOWN_EXTENSIONS.has(extension)) return { kind: 'markdown', language: 'markdown', binary: false }
  if (file.kind === 'csv' || language === 'csv' || CSV_EXTENSIONS.has(extension)) return { kind: 'csv', language: language || 'csv', binary: false }

  return { kind: 'code', language: language || extension.replace('.', '') || 'text', binary: false }
}

/** 主进程 `ProjectFileNode.kind` 兼容：远程文件列表里只有 file/directory。 */
export function previewKindFromLanguage(language: string | undefined, kind: string | undefined): PreviewKind {
  const normalizedLanguage = (language ?? '').toLowerCase()
  if (kind === 'image' || kind === 'pdf' || kind === 'video' || kind === 'audio' || kind === 'docx' || kind === 'unsupported') return kind
  if (normalizedLanguage === 'markdown') return 'markdown'
  if (normalizedLanguage === 'csv') return 'csv'
  return 'code'
}
