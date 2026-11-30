import type { ComponentType } from 'react'
import { FileYSceneViewer } from './FileYSceneViewer'

/**
 * 文本型富预览的静态注册表：按扩展名决定用哪个 Viewer，命中不了就走原来的 Monaco 文本编辑。
 *
 * 只做「扩展名 → 组件」这一件事：不做动态插件加载、MIME 探测、生命周期框架，
 * 需要新类型时往 FILE_VIEWERS 里加一项即可。
 */

export type FileViewerProps = {
  /** 入口文件的文本内容（主进程按 utf-8 读回，场景引擎自己解析）。 */
  source: string
  projectPath: string
  relativePath: string
  monacoTheme: 'vs' | 'vs-dark'
  /** 交互动作里「打开另一个文件」的出口，接代码页的打开能力。 */
  onOpenFile?: (relativePath: string) => void
}

export type FileViewerDefinition = {
  id: string
  extensions: readonly string[]
  component: ComponentType<FileViewerProps>
}

export const FILE_VIEWERS: FileViewerDefinition[] = [{ id: 'yscene', extensions: ['.yscene'], component: FileYSceneViewer }]

function extensionOf(relativePath: string): string {
  const name = relativePath.split('/').pop() ?? relativePath
  const dotIndex = name.lastIndexOf('.')
  // `.gitignore` 这类以点开头的文件名没有扩展名可言。
  if (dotIndex <= 0) return ''
  return name.slice(dotIndex).toLowerCase()
}

export function resolveViewer(relativePath: string | null): FileViewerDefinition | null {
  if (!relativePath) return null
  const extension = extensionOf(relativePath)
  if (!extension) return null
  return FILE_VIEWERS.find((viewer) => viewer.extensions.includes(extension)) ?? null
}
