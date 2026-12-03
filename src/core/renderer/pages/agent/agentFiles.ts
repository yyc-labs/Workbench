import type { LocalAgentFileAttachment } from '../../../shared/localAgent/types'

export const MAX_AGENT_FILES = 10

/** 只有图片管道支持的格式走压缩；其余图片类型（gif/svg/bmp）按普通文件挂上。 */
const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp)$/i
const IS_WINDOWS = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent)

/** 路径统一成 POSIX 斜杠并去掉末尾斜杠，避免同一文件因分隔符差异重复。 */
function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '')
}

function compareKey(value: string): string {
  const normalized = normalizeSlashes(value)
  return IS_WINDOWS ? normalized.toLowerCase() : normalized
}

export function isImageFilePath(filePath: string): boolean {
  return IMAGE_EXTENSIONS.test(filePath)
}

export function basenameOf(filePath: string): string {
  const normalized = normalizeSlashes(filePath)
  return normalized.split('/').pop() || normalized
}

/** 项目内文件返回 POSIX 相对路径；项目外（含项目根本身）返回 null。 */
export function relativePathWithinProject(projectPath: string, filePath: string): string | null {
  if (!projectPath) return null
  const root = compareKey(projectPath)
  const target = compareKey(filePath)
  if (!target || target === root || !target.startsWith(`${root}/`)) return null
  return normalizeSlashes(filePath).slice(normalizeSlashes(projectPath).length + 1)
}

export function createFileAttachment(filePath: string, projectPath: string, kind: 'file' | 'directory' = 'file'): LocalAgentFileAttachment {
  const normalizedPath = normalizeSlashes(filePath)
  return {
    id: `${kind === 'directory' ? 'folder' : 'file'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: basenameOf(normalizedPath),
    path: normalizedPath,
    relativePath: relativePathWithinProject(projectPath, normalizedPath),
    ...(kind === 'directory' ? { kind: 'directory' as const } : {}),
  }
}

/** 树拖拽载荷是项目相对路径、目录带尾斜杠：拼回绝对路径并保留尾斜杠供 prepareAttachedPaths 识别目录。 */
export function resolveProjectDragPaths(projectPath: string, relativePaths: readonly string[]): string[] {
  const root = normalizeSlashes(projectPath)
  return relativePaths.map((raw) => {
    const directory = /[\\/]$/.test(raw)
    const joined = `${root}/${normalizeSlashes(raw)}`
    return directory ? `${joined}/` : joined
  })
}

/**
 * 粘贴/拖入的路径按类型分流：图片先读成 File 走压缩管道（后续作为图片附件），
 * 其余作为文件附件（只记路径）。图片读取失败时降级成普通文件，至少把路径交给模型。
 * 目录（尾斜杠标记）只收项目内的：项目外目录没有浏览通道，直接忽略。
 */
export async function prepareAttachedPaths(paths: string[], projectPath: string, existingPaths: ReadonlySet<string>): Promise<{ files: LocalAgentFileAttachment[]; imageFiles: File[] }> {
  const files: LocalAgentFileAttachment[] = []
  const imageFiles: File[] = []
  const seen = new Set(existingPaths)
  for (const raw of paths) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const isDirectory = /[\\/]$/.test(trimmed)
    const filePath = normalizeSlashes(trimmed)
    console.log('[agent-drop] prepare path', { raw: trimmed, isDirectory, filePath, duplicate: seen.has(filePath) })
    if (!filePath || seen.has(filePath)) continue
    if (isDirectory) {
      if (!relativePathWithinProject(projectPath, filePath)) continue
      seen.add(filePath)
      files.push(createFileAttachment(filePath, projectPath, 'directory'))
      continue
    }
    if (isImageFilePath(filePath)) {
      try {
        const dataUrl = await window.electronAPI.readLocalImageAsDataUrl(filePath)
        const blob = await (await fetch(dataUrl)).blob()
        imageFiles.push(new File([blob], basenameOf(filePath), { type: blob.type || 'image/png' }))
        continue
      } catch {
        // 读不到图片内容就按普通文件挂上，路径仍然可用。
      }
    }
    seen.add(filePath)
    files.push(createFileAttachment(filePath, projectPath))
  }
  return { files, imageFiles }
}
