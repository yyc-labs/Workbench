import { fileNameFromRelativePath } from '../../lib/projectPaths'
/** 一轮对话的改动文件展示模型：卡片按它汇总，不按它堆条数。 */
export type AgentTurnChangedFile = {
  path: string
  added: number
  removed: number
  /** create=本轮首次写入是新建；overwrite=覆盖原文件；delete=删除。 */
  kind: 'create' | 'overwrite' | 'delete'
  /** absolute=项目外文件，右侧工作区无法预览。 */
  scope?: 'project' | 'absolute'
}

type TurnChangeEntry = AgentTurnChangedFile & { at?: number }

/**
 * 一轮里同一文件可能被写多次（先新建再修改）：按路径合并成一条，
 * 类型取最早一次，增删行数累加，顺序沿用首次写入的先后。
 */
export function aggregateTurnChangedFiles(changes: readonly TurnChangeEntry[]): AgentTurnChangedFile[] {
  const byPath = new Map<string, AgentTurnChangedFile>()
  for (const change of changes) {
    const existing = byPath.get(change.path)
    if (existing) {
      existing.added += change.added
      existing.removed += change.removed
      continue
    }
    byPath.set(change.path, {
      path: change.path,
      added: change.added,
      removed: change.removed,
      kind: change.kind,
      ...(change.scope ? { scope: change.scope } : {}),
    })
  }
  return [...byPath.values()]
}

export type TurnChangesClipboardMode = 'name' | 'path'

/**
 * 卡片右键「复制」的文本：取文件名或完整路径，去重保序，单换行拼接。
 * 按名字复制时要去重——不同目录下的同名文件（两个 index.ts）拼进对话里没有意义。
 */
export function buildTurnChangesClipboardText(files: readonly AgentTurnChangedFile[], mode: TurnChangesClipboardMode): string {
  const seen = new Set<string>()
  const lines: string[] = []
  for (const file of files) {
    const value = (mode === 'name' ? fileNameFromRelativePath(file.path) : file.path).trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    lines.push(value)
  }
  return lines.join('\n')
}
