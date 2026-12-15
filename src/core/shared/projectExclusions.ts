/**
 * 项目级代码排除配置的归一化与变更单一事实源。
 * 消费方：renderer（appStore.workspaceSlice / useCodeTreePathActions）与
 * main（config.ts 读写 project-launcher-config.json → project-file 合并判定）。
 * 相对路径校验复用 rememberedDirectories 的同一套规则，避免两处漂移。
 */

import { normalizeRememberedDirectories } from './rememberedDirectories'
import type { ProjectCodeExclusionsConfig } from './types'

/** 单张项目级清单的上限（与全局 codeFileExclusions 的 200 条对齐）。 */
export const MAX_PROJECT_CODE_EXCLUSIONS = 200

function normalizeDirectoryList(value: unknown): string[] {
  return normalizeRememberedDirectories(value, MAX_PROJECT_CODE_EXCLUSIONS) ?? []
}

/** 两张清单都为空时返回 undefined，避免把空配置写进 workspace 快照。 */
export function normalizeProjectCodeExclusions(value: unknown): ProjectCodeExclusionsConfig | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as { excludedDirectories?: unknown; includedDirectories?: unknown }
  const excludedDirectories = normalizeDirectoryList(raw.excludedDirectories)
  const includedDirectories = normalizeDirectoryList(raw.includedDirectories)
  if (excludedDirectories.length === 0 && includedDirectories.length === 0) return undefined
  return { excludedDirectories, includedDirectories }
}

function isSameOrDescendantPath(candidate: string, base: string): boolean {
  return candidate === base || candidate.startsWith(`${base}/`)
}

function normalizeRelativeForMatch(value: string): string {
  return value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+|\/+$/g, '')
}

function longestAncestorMatch(relativePath: string, candidates: readonly string[]): string | undefined {
  let best: string | undefined
  for (const raw of candidates) {
    const candidate = normalizeRelativeForMatch(raw)
    if (!candidate) continue
    if (relativePath !== candidate && !relativePath.startsWith(`${candidate}/`)) continue
    if (!best || candidate.length > best.length) best = candidate
  }
  return best
}

/**
 * 判定项目内相对路径是否命项目级排除规则（写操作专用）。
 * 规则：祖先/自身命中 excludedDirectories 即排除；若更具体（或同长度）的
 * includedDirectories 命中，则放行——项目级规则更具体时优先。
 */
export function resolveProjectPathExclusion(relativePath: string, config: ProjectCodeExclusionsConfig | undefined): { excluded: boolean; excludedBy?: string; includedBy?: string } {
  if (!config) return { excluded: false }
  const normalized = normalizeRelativeForMatch(relativePath)
  if (!normalized) return { excluded: false }
  const excludedBy = longestAncestorMatch(normalized, config.excludedDirectories)
  if (!excludedBy) return { excluded: false }
  const includedBy = longestAncestorMatch(normalized, config.includedDirectories)
  if (includedBy && includedBy.length >= excludedBy.length) return { excluded: false, includedBy }
  return { excluded: true, excludedBy }
}

export type ProjectExclusionChange = {
  /** exclude = 加入项目排除；include = 加入项目不排除（override）；remove-exclude / remove-include = 仅撤销对应条目。 */
  action: 'exclude' | 'include' | 'remove-exclude' | 'remove-include'
  relativePath: string
}

/**
 * 把一次右键操作折算成新的项目级配置（互斥维护）：
 * - exclude/include 作用于该路径及其子树：另一张清单中同路径/后代条目一并移除，
 *   本清单中冗余的后代条目也一并收拢；祖先条目保留——更具体的规则在合并判定里优先，
 *   不影响兄弟目录的现状。
 * - remove-exclude 只撤销该路径自身的排除条目，之后回落到全局判定。
 * - remove-include 只撤销该路径自身的「不排除」override，之后回落到全局判定。
 */
export function applyProjectExclusionChange(current: ProjectCodeExclusionsConfig | undefined, change: ProjectExclusionChange): ProjectCodeExclusionsConfig | undefined {
  const target = normalizeRememberedDirectories([change.relativePath], 1)?.[0]
  if (!target) return current

  const excluded = new Set(current?.excludedDirectories ?? [])
  const included = new Set(current?.includedDirectories ?? [])

  if (change.action === 'exclude') {
    excluded.add(target)
    for (const path of included) {
      if (isSameOrDescendantPath(path, target)) included.delete(path)
    }
    for (const path of excluded) {
      if (path !== target && isSameOrDescendantPath(path, target)) excluded.delete(path)
    }
  } else if (change.action === 'include') {
    included.add(target)
    for (const path of excluded) {
      if (isSameOrDescendantPath(path, target)) excluded.delete(path)
    }
    for (const path of included) {
      if (path !== target && isSameOrDescendantPath(path, target)) included.delete(path)
    }
  } else if (change.action === 'remove-exclude') {
    excluded.delete(target)
  } else {
    included.delete(target)
  }

  return normalizeProjectCodeExclusions({
    excludedDirectories: Array.from(excluded),
    includedDirectories: Array.from(included),
  })
}
