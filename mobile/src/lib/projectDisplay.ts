import type { RemoteProject, RemoteThread } from '../state/appStore'
import { threadOrderTime } from './threadOrder'

/** 与桌面 shared/types/project.ts 同一套强调色 key，具体色值在 app.css 里按主题给出。 */
const ACCENT_KEYS = ['blue', 'green', 'amber', 'violet', 'cyan', 'pink', 'slate'] as const

export type ProjectAccentKey = (typeof ACCENT_KEYS)[number]

export function resolveProjectAccentKey(project: Pick<RemoteProject, 'color' | 'type' | 'customType'>): ProjectAccentKey {
  if (project.color && (ACCENT_KEYS as readonly string[]).includes(project.color)) return project.color as ProjectAccentKey
  switch (project.type) {
    case 'next.js':
    case 'nuxt':
    case 'vite':
      return 'blue'
    case 'node':
      return 'green'
    case 'android':
      return 'cyan'
    case 'python':
    case 'django':
    case 'flask':
    case 'fastapi':
      return 'violet'
    default:
      return 'slate'
  }
}

export function projectTypeLabel(project: Pick<RemoteProject, 'type' | 'customType'>): string {
  const raw = (project.customType?.trim() || project.type?.trim() || '').toLowerCase()
  if (!raw || raw === 'unknown') return 'Unknown'
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

/** 手机窄屏给路径更长一点的省略空间：保留盘符/根与末尾目录名。 */
export function middleTruncatePath(pathValue: string, keepStart = 16, keepEnd = 14): string {
  const normalized = pathValue.trim()
  const limit = keepStart + keepEnd + 1
  if (normalized.length <= limit) return normalized
  return `${normalized.slice(0, keepStart)}…${normalized.slice(normalized.length - keepEnd)}`
}

export type ProjectEnvironment = 'windows' | 'ubuntu' | 'unknown'

/** 与桌面 shared/projectEnvironment.ts 同规则：按路径形状判断运行环境。 */
export function detectProjectEnvironment(pathValue: string): ProjectEnvironment {
  const normalized = pathValue.trim().replace(/\\/g, '/')
  if (!normalized) return 'unknown'
  if (/^\/\/(?:wsl\.localhost|wsl\$)\//i.test(normalized)) return 'ubuntu'
  if (/^[a-z]:\//i.test(normalized)) return 'windows'
  if (/^\/?mnt\/[a-z](?:\/|$)/i.test(normalized)) return 'windows'
  if (normalized.startsWith('/')) return 'ubuntu'
  return 'unknown'
}

/**
 * 新建会话时项目选择器的顺序：按「该项目最后一次会话」倒序，和会话页的项目分组同序。
 * 电脑下发的项目顺序是首页那一套（最近打开/固定/分类），手机上刚聊过的项目不一定在最前面；
 * 用户新建会话时最想选的就是刚聊完的那个项目，所以这里改成按最后会话时间排。
 * 时间用 threadOrderTime（运行中的会话停在开跑那一刻）：既跟会话页同一套基准，
 * 也不会因为某条会话在跑就被实时重排。
 * 还没有会话（或会话都是已归档）的项目排在后面，保持传入顺序，不让它们抢前面几个位置。
 */
export function orderProjectsByLastSession(projects: RemoteProject[], threads: RemoteThread[]): RemoteProject[] {
  const latestByProject = new Map<string, number>()
  for (const thread of threads) {
    if (thread.archivedAt) continue
    const at = threadOrderTime(thread)
    if (at <= 0) continue
    const current = latestByProject.get(thread.projectId)
    if (current === undefined || at > current) latestByProject.set(thread.projectId, at)
  }
  return projects
    .map((project, index) => ({ project, index, at: latestByProject.get(project.id) ?? 0 }))
    .sort((left, right) => (left.at === right.at ? left.index - right.index : right.at - left.at))
    .map((entry) => entry.project)
}
