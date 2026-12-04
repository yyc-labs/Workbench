import { stat } from 'node:fs/promises'
import type { DroppedPathPlan } from '../../../shared/types'

/**
 * 全局拖放的落点分类：按文件系统类型判定，而不是看后缀。
 * - 目录 → 添加为项目；
 * - 普通文件（含预览页不支持的格式）→ 打开全局文件预览；
 * - 不存在/无法访问的路径直接忽略，避免把失败留到下游。
 */
export async function planDroppedFileSystemPaths(paths: readonly string[]): Promise<DroppedPathPlan> {
  const seen = new Set<string>()
  const filePaths: string[] = []
  const directoryPaths: string[] = []

  for (const raw of paths) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    try {
      const stats = await stat(trimmed)
      if (stats.isDirectory()) directoryPaths.push(trimmed)
      else if (stats.isFile()) filePaths.push(trimmed)
    } catch {
      // 路径在拖拽后消失等场景：静默忽略。
    }
  }

  return { filePaths, directoryPaths }
}
