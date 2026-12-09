import type { RemoteProject } from '../state/appStore'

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
