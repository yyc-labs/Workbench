import { joinProjectPath } from './projectPaths'

/**
 * 文件树拖拽 → 终端输入：相对路径转绝对路径、WSL UNC 转 POSIX、加双引号。
 * 纯函数，便于单测；不依赖 store / electron。
 */

const WSL_UNC_PATTERN = /^\/\/(?:wsl\.localhost|wsl\$)\/[^/]+\/?(.*)$/i

function toTerminalRuntimePath(projectRoot: string, absolutePath: string): string {
  const normalizedRoot = projectRoot.trim().replace(/\\/g, '/')
  if (!/^\/\/(?:wsl\.localhost|wsl\$)\//i.test(normalizedRoot)) return absolutePath
  const normalizedPath = absolutePath.replace(/\\/g, '/')
  const match = normalizedPath.match(WSL_UNC_PATTERN)
  if (!match) return absolutePath
  const rest = (match[1] ?? '').replace(/^\/+/, '')
  return rest ? `/${rest}` : '/'
}

/** 单条项目相对路径 → 终端所在环境的绝对路径。 */
export function resolveTerminalProjectPath(projectRoot: string, relativePath: string): string {
  return toTerminalRuntimePath(projectRoot, joinProjectPath(projectRoot, relativePath))
}

/** 多条项目相对路径 → 带双引号、空格分隔的终端输入文本（如 `"C:\repo\a b.ts"`）。 */
export function formatTerminalPathInput(projectRoot: string, relativePaths: readonly string[]): string {
  return relativePaths.map((relativePath) => `"${resolveTerminalProjectPath(projectRoot, relativePath)}"`).join(' ')
}
