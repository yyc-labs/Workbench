import { isPreviewableFilePath } from '../../shared/filePreviewRules'

/**
 * 全局拖放（document 级）落点的分流规则：
 * - 可预览的文件（后缀白名单见 shared/filePreviewRules）→ 直接打开全局文件预览并展示；
 * - 其余路径（项目文件夹等）→ 维持原有的「添加为项目」行为。
 * 一次拖入多个文件时只预览第一个（预览页一次只展示一个文件），顺序按拖拽顺序取第一个可预览项。
 */
export type DroppedPathPlan = {
  previewPath: string | null
  projectPaths: string[]
}

export function planDroppedPaths(paths: readonly string[]): DroppedPathPlan {
  const seen = new Set<string>()
  const previewable: string[] = []
  const projectPaths: string[] = []

  for (const raw of paths) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    if (isPreviewableFilePath(trimmed)) previewable.push(trimmed)
    else projectPaths.push(trimmed)
  }

  return { previewPath: previewable[0] ?? null, projectPaths }
}
