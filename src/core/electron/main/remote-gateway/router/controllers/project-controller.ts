import { detectProjectEnvironment } from '../../../../../shared/projectEnvironment'
import { projectIdFromPath } from '../../../../../shared/rules'
import { detectProject } from '../../../detector'
import { projectDisplayName, type RemoteRouterDeps } from '../context'

/**
 * 技术栈/包管理器存储在桌面本地，由目录扫描得出，不在 AppConfig 里。
 * WSL UNC 路径跳过扫描：列一次项目不该把休眠的发行版冷启动。
 */
function detectStack(projectPath: string): { type?: string; packageManager?: string } {
  if (detectProjectEnvironment(projectPath) === 'ubuntu') return {}
  const detected = detectProject(projectPath)
  return detected ? { type: detected.type, packageManager: detected.packageManager } : {}
}

export async function listProjects(deps: RemoteRouterDeps) {
  const config = deps.loadConfig()
  const projects = config.projects.map((project) => {
    let id = ''
    try {
      id = projectIdFromPath(project.path)
    } catch {
      id = ''
    }
    return {
      id,
      name: projectDisplayName(project),
      path: project.path,
      color: project.color,
      lastOpened: project.lastOpened,
      // 分类与卡片展示字段：手机端按桌面首页同一套信息渲染，只读。
      pinned: project.pinned === true,
      folderId: project.folderId ?? null,
      tagIds: project.tagIds ?? [],
      customType: project.customType,
      ...detectStack(project.path),
    }
  })
  const bySortOrder = (a: { sortOrder: number }, b: { sortOrder: number }) => a.sortOrder - b.sortOrder
  const folders = [...(config.folders ?? [])].sort(bySortOrder).map((folder) => ({ id: folder.id, name: folder.name, color: folder.color }))
  const tags = [...(config.tags ?? [])].sort(bySortOrder).map((tag) => ({ id: tag.id, name: tag.name, color: tag.color }))
  return { projects: projects.filter((project) => project.id), folders, tags }
}
