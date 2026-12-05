/** Project/workspace domain contract. */
export type ProjectType = 'next.js' | 'vite' | 'android' | 'nuxt' | 'node' | 'django' | 'flask' | 'fastapi' | 'python' | 'unknown'

/** 项目图标砖强调色。色号存 key 而非裸 hex，具体颜色由主题 token --project-accent-<key> 提供，保证深浅主题都协调。 */
export type ProjectAccentKey = 'blue' | 'green' | 'amber' | 'violet' | 'cyan' | 'pink' | 'slate'

export const PROJECT_ACCENT_KEYS: readonly ProjectAccentKey[] = ['blue', 'green', 'amber', 'violet', 'cyan', 'pink', 'slate']

/** 手动选色优先；未选时按识别出的技术栈自动分色。 */
export function resolveProjectAccentKey(project: { color?: ProjectAccentKey; type?: ProjectType }): ProjectAccentKey {
  if (project.color && PROJECT_ACCENT_KEYS.includes(project.color)) return project.color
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

export type {
  DetectionRule,
  ProjectCodeCursorPosition,
  ProjectCodeFileDrawerState,
  ProjectCodeSession,
  ProjectDocLink,
  ProjectDocLinkKind,
  ProjectDocLinkSshRoute,
  ProjectDocLinkTag,
  ProjectFolder,
  ProjectInfo,
  ProjectTag,
  SavedProject,
} from '../types'
