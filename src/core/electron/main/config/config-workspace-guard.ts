import type { AppConfig } from '../../../shared/types'

/**
 * 空工作区快照保护：renderer 热更新重建 store 后，未水合的空状态会被任意工作区操作提交，
 * 把磁盘上完整项目列表整体清空。正常删除项目一定携带 removedProjects 记录，
 * 因此「项目全部清空且无删除记录」只可能是异常快照，必须拒绝写盘。
 */
export function isDestructiveEmptyWorkspaceSnapshot(partial: Partial<AppConfig>, current: Pick<AppConfig, 'projects'>): boolean {
  if (!Array.isArray(partial.projects) || partial.projects.length !== 0) return false
  if (current.projects.length === 0) return false
  return !(Array.isArray(partial.removedProjects) && partial.removedProjects.length > 0)
}
