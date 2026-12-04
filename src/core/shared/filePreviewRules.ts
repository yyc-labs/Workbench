import type { FilePreviewKind } from './types/filePreview'

/**
 * 全局文件预览的后缀白名单：主进程 argv 路由、打开对话框与 renderer 拖拽共用。
 * 分类口径与项目内文件预览（project-file/shared.ts）保持一致。
 * DOCX 走项目内同一套双模式预览（docx-preview / LibreOffice→PDF），因此也在这里登记。
 * 注意：这份白名单只决定「应用内能预览什么」；安装包的系统文件关联
 * （electron-builder.yml fileAssociations）刻意更窄——可执行脚本、网页、图片、PDF、
 * 音视频等有原生双击行为的类型不抢默认关联，避免破坏文件的原本能力。
 */

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.tiff', '.tif', '.avif']
const MARKDOWN_EXTENSIONS = ['.md', '.markdown', '.mdx', '.mdc']
const CSV_EXTENSIONS = ['.csv', '.tsv']
const HTML_EXTENSIONS = ['.html', '.htm']
const PDF_EXTENSIONS = ['.pdf']
const DOCX_EXTENSIONS = ['.docx']
const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov']
const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a']
const TEXT_EXTENSIONS = [
  '.txt',
  '.log',
  '.json',
  '.jsonc',
  '.xml',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.conf',
  '.env',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.kts',
  '.c',
  '.h',
  '.cpp',
  '.cc',
  '.cxx',
  '.hpp',
  '.cs',
  '.rb',
  '.php',
  '.swift',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.bat',
  '.cmd',
  '.sql',
  '.vue',
  '.svelte',
  '.lua',
  '.proto',
  '.graphql',
  '.yscene',
]

const kindByExtension = new Map<string, FilePreviewKind>()
for (const ext of IMAGE_EXTENSIONS) kindByExtension.set(ext, 'image')
for (const ext of MARKDOWN_EXTENSIONS) kindByExtension.set(ext, 'markdown')
for (const ext of CSV_EXTENSIONS) kindByExtension.set(ext, 'csv')
for (const ext of HTML_EXTENSIONS) kindByExtension.set(ext, 'html')
for (const ext of DOCX_EXTENSIONS) kindByExtension.set(ext, 'docx')
for (const ext of PDF_EXTENSIONS) kindByExtension.set(ext, 'pdf')
for (const ext of VIDEO_EXTENSIONS) kindByExtension.set(ext, 'video')
for (const ext of AUDIO_EXTENSIONS) kindByExtension.set(ext, 'audio')
for (const ext of TEXT_EXTENSIONS) kindByExtension.set(ext, 'text')

export const FILE_PREVIEW_EXTENSION_GROUPS: Array<{ name: string; extensions: readonly string[] }> = [
  { name: 'All Previewable', extensions: [...kindByExtension.keys()] },
  { name: 'Markdown', extensions: MARKDOWN_EXTENSIONS },
  { name: 'Text & Code', extensions: TEXT_EXTENSIONS },
  { name: 'CSV', extensions: CSV_EXTENSIONS },
  { name: 'Web Page', extensions: HTML_EXTENSIONS },
  { name: 'Word (DOCX)', extensions: DOCX_EXTENSIONS },
  { name: 'Image', extensions: IMAGE_EXTENSIONS },
  { name: 'PDF', extensions: PDF_EXTENSIONS },
  { name: 'Video', extensions: VIDEO_EXTENSIONS },
  { name: 'Audio', extensions: AUDIO_EXTENSIONS },
]

export const FILE_PREVIEW_TEXT_KINDS: ReadonlySet<FilePreviewKind> = new Set<FilePreviewKind>(['markdown', 'text', 'csv', 'html'])
/** 走 readBinary 通道、以 blob URL 承载的二进制类型；docx 有自己的按需读取通道。 */
export const FILE_PREVIEW_BINARY_KINDS: ReadonlySet<FilePreviewKind> = new Set<FilePreviewKind>(['image', 'pdf', 'video', 'audio'])

export function extensionOfFilePath(filePath: string): string {
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath
  const dotIndex = fileName.lastIndexOf('.')
  if (dotIndex < 0) return ''
  // `.env` 这类点文件整体就是键名；普通文件取最后一个点之后的扩展名。
  return fileName.slice(dotIndex).toLowerCase()
}

export function classifyFilePreviewPath(filePath: string): FilePreviewKind | null {
  return kindByExtension.get(extensionOfFilePath(filePath)) ?? null
}

export function isPreviewableFilePath(filePath: string): boolean {
  return classifyFilePreviewPath(filePath) !== null
}
