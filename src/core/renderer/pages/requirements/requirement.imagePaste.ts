import type { ProjectFileWriteImageResult } from '../../../shared/types'
import { joinPosixPaths, MARKDOWN_PASTE_IMAGE_DIRECTORY, normalizeMarkdownImageExtensionFromMime, parseImageFileFromClipboardEvent, relativePosixPath, sanitizeMarkdownImageAlt } from '../code/code.markdown'

/** 需求正文落在项目里的 .yworkbench/requirements，图片附件放同目录下的 .attachments。 */
export const REQUIREMENT_BODY_DIRECTORY = joinPosixPaths('.yworkbench', 'requirements')
export const REQUIREMENT_IMAGE_DIRECTORY = joinPosixPaths(REQUIREMENT_BODY_DIRECTORY, MARKDOWN_PASTE_IMAGE_DIRECTORY)

/**
 * 输入框里的一张已落盘图片：正文里先不出现引用，发送时才追加，
 * 期间以缩略图胶囊呈现（点开看大图，移除只影响本次输入，不删盘上文件）。
 */
export type RequirementImageAttachment = {
  /** 相对项目根的路径，用于解析缩略图与大图。 */
  relativePath: string
  /** 胶囊与大图标题（文件名）。 */
  name: string
  /** 发送时追加进正文的 Markdown 引用，路径相对需求文件所在目录。 */
  markdownRef: string
}

async function readFileAsBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function toMarkdownImageReference(relativeFromBodyDir: string): string {
  const normalized = relativeFromBodyDir.startsWith('./') || relativeFromBodyDir.startsWith('../') ? relativeFromBodyDir : `./${relativeFromBodyDir}`
  return `![${sanitizeMarkdownImageAlt(relativeFromBodyDir)}](${normalized})`
}

/** 工作区路径引用（不复制、不落盘）：文件夹与文件在输入框里都只做一枚胶囊，发送时才写成 Markdown 链接。 */
export type RequirementPathReference = {
  /** 相对项目根的路径（不含尾斜杠）。 */
  relativePath: string
  kind: 'file' | 'directory'
  /** 胶囊文案（末段名）。 */
  name: string
}

/** 拖拽载荷与搜索弹层给的是「带尾斜杠 = 目录」的路径串，统一收敛成引用对象。 */
export function toRequirementPathReference(rawPath: string, kind?: 'file' | 'directory'): RequirementPathReference | null {
  const trimmed = rawPath.trim().replace(/\\/g, '/')
  if (!trimmed || trimmed === '.') return null
  const isDirectory = kind === 'directory' || trimmed.endsWith('/')
  const relativePath = trimmed.replace(/\/+$/, '')
  if (!relativePath) return null
  return { relativePath, kind: isDirectory ? 'directory' : 'file', name: relativePath.split('/').pop() ?? relativePath }
}

async function writeClipboardImage(projectPath: string, event: ClipboardEvent): Promise<ProjectFileWriteImageResult | null> {
  const file = parseImageFileFromClipboardEvent(event)
  if (file?.type.startsWith('image/')) {
    return await window.electronAPI.writeProjectImageFile(projectPath, REQUIREMENT_IMAGE_DIRECTORY, normalizeMarkdownImageExtensionFromMime(file.type), await readFileAsBase64(file))
  }

  // 剪贴板事件里没有图片文件时（例如截图直接 Ctrl+V），回落到主进程读位图。
  const pngBase64 = window.electronAPI.readClipboardImagePngBase64()
  if (!pngBase64) return null
  return await window.electronAPI.writeProjectImageFile(projectPath, REQUIREMENT_IMAGE_DIRECTORY, 'png', pngBase64)
}

/** 粘贴图片并落盘，返回输入框可用的附件描述。 */
export async function pasteRequirementImageAttachment(projectPath: string, event: ClipboardEvent): Promise<RequirementImageAttachment | null> {
  const saved = await writeClipboardImage(projectPath, event)
  if (!saved) return null
  const relativeFromBodyDir = relativePosixPath(REQUIREMENT_BODY_DIRECTORY, saved.relativePath)
  return {
    relativePath: saved.relativePath,
    name: saved.relativePath.split('/').pop() ?? saved.relativePath,
    markdownRef: toMarkdownImageReference(relativeFromBodyDir),
  }
}

/** 粘贴图片并直接返回 Markdown 引用，供「正文里就地插入」的编辑器使用。 */
export async function pasteRequirementImage(projectPath: string, event: ClipboardEvent): Promise<string | null> {
  const attachment = await pasteRequirementImageAttachment(projectPath, event)
  return attachment?.markdownRef ?? null
}

/** 在 textarea 光标处插入文本；无光标信息时追加到末尾。 */
export function insertAtTextareaCursor(element: HTMLTextAreaElement, value: string, inserted: string): string {
  const start = element.selectionStart ?? value.length
  const end = element.selectionEnd ?? value.length
  return `${value.slice(0, start)}${inserted}${value.slice(end)}`
}
