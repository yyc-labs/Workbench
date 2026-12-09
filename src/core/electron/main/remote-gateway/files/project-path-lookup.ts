import { projectIdFromPath } from '../../../../shared/rules'
import type { AppConfig } from '../../../../shared/types'

/** 远程文件 API 的 projectId ↔ 项目绝对路径换算（与 `app-services` 的 getProjectPathById 同口径）。 */
export function resolveRemoteProjectPath(config: AppConfig, projectId: string): string | null {
  for (const project of config.projects) {
    try {
      if (projectIdFromPath(project.path) === projectId) return project.path
    } catch {
      // 非法路径的旧项目直接跳过，不影响其它项目命中。
    }
  }
  return null
}

/** 反向映射：watcher 事件带的是项目路径，广播前需要换成手机认识的 projectId。 */
export function projectIdOfPath(projectPath: string): string | null {
  try {
    return projectIdFromPath(projectPath)
  } catch {
    return null
  }
}
