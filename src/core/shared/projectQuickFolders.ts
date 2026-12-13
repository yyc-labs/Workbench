/**
 * 项目内「快捷目录」配置的归一化单一事实源。
 * 消费方：renderer（appStore.workspaceSlice / code 页面 UI）。
 * 相对路径校验规则对齐 rememberedDirectories：拒绝绝对路径与 .. 越界，
 * 但保留用户输入顺序（顺序即卡片展示顺序），不去重排序。
 */

import type { ProjectQuickFolder, ProjectQuickFolderTarget } from './types'

/** 单个项目的快捷目录条数上限。 */
export const MAX_PROJECT_QUICK_FOLDERS = 50
/** 名称最大长度，避免超长文本撑破卡片。 */
const MAX_NAME_LENGTH = 60

const VALID_TARGETS: ReadonlySet<string> = new Set<ProjectQuickFolderTarget>(['first-child', 'last-child', 'file'])

/** 校验并规范化一条项目内相对路径；非法（绝对/越界/空段）时返回 null。 */
export function normalizeQuickFolderPath(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const unified = value.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  if (!unified) return null
  if (unified.startsWith('/')) return null
  if (/^[A-Za-z]:/.test(unified)) return null
  const segments = unified.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null
  return segments.join('/')
}

/**
 * 归一化快捷目录列表：保留顺序、按 relativePath 去重、过滤非法 target/路径/名称。
 * 空配置或非法输入返回 []（调用方据此写回 undefined 以避免空数组落盘）。
 */
export function normalizeProjectQuickFolders(value: unknown): ProjectQuickFolder[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: ProjectQuickFolder[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const raw = item as { id?: unknown; name?: unknown; relativePath?: unknown; target?: unknown }
    const relativePath = normalizeQuickFolderPath(raw.relativePath)
    if (!relativePath || seen.has(relativePath)) continue
    if (typeof raw.target !== 'string' || !VALID_TARGETS.has(raw.target)) continue
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_NAME_LENGTH) : ''
    if (!name) continue
    seen.add(relativePath)
    const id = typeof raw.id === 'string' && raw.id ? raw.id : relativePath
    result.push({ id, name, relativePath, target: raw.target as ProjectQuickFolderTarget })
    if (result.length >= MAX_PROJECT_QUICK_FOLDERS) break
  }
  return result
}
