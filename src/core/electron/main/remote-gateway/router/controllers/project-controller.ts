import { projectIdFromPath } from '../../../../../shared/rules'
import { projectDisplayName, type RemoteRouterDeps } from '../context'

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
    }
  })
  return { projects: projects.filter((project) => project.id) }
}
