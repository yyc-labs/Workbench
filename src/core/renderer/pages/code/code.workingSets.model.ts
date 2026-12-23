import type { ProjectFileNode } from '../../../shared/types'
import { type CodeWorkspacePanel, normalizeDroppedPaths, normalizeWorkspaceEntryPath } from './code.workspaceRailModel'

/**
 * 工作集（Working Set）纯数据模型：一组命名的文件/目录路径，用于把文件树裁剪到该范围。
 * 不依赖 React / DOM，供 hook 与 Node test 直接复用。
 */

export const CODE_WORKING_SETS_VERSION = 1
export const CODE_WORKING_SET_MAX_SETS = 30
export const CODE_WORKING_SET_MAX_PATHS_PER_SET = 200
export const CODE_WORKING_SET_MAX_NAME_LENGTH = 60

export type WorkingSet = {
  id: string
  name: string
  paths: string[]
}

export type WorkingSetsState = {
  version: typeof CODE_WORKING_SETS_VERSION
  sets: WorkingSet[]
  /** 当前激活的工作集 id；null = 不过滤，文件树显示全部。 */
  activeId: string | null
}

export function createEmptyWorkingSetsState(): WorkingSetsState {
  return { version: CODE_WORKING_SETS_VERSION, sets: [], activeId: null }
}

function normalizeId(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const id = raw.trim()
  return id.length > 0 && id.length <= 200 ? id : ''
}

function normalizeName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, CODE_WORKING_SET_MAX_NAME_LENGTH)
}

/** 归一化单个工作集：路径去重保序，空路径集视为无效。 */
export function normalizeWorkingSet(raw: unknown): WorkingSet | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const id = normalizeId(record.id)
  const name = normalizeName(record.name)
  if (!id || !name) return null
  const rawPaths = Array.isArray(record.paths) ? record.paths.filter((item): item is string => typeof item === 'string') : []
  const paths = normalizeDroppedPaths(rawPaths).slice(0, CODE_WORKING_SET_MAX_PATHS_PER_SET)
  if (paths.length === 0) return null
  return { id, name, paths }
}

/** 持久化/外部输入归一化：校验每条、去重 id、限制条数、修正激活 id。 */
export function normalizeWorkingSetsState(raw: unknown): WorkingSetsState {
  if (!raw || typeof raw !== 'object') return createEmptyWorkingSetsState()
  const record = raw as Record<string, unknown>
  const rawSets = Array.isArray(record.sets) ? record.sets : []
  const sets: WorkingSet[] = []
  const seenIds = new Set<string>()
  for (const entry of rawSets) {
    const set = normalizeWorkingSet(entry)
    if (!set || seenIds.has(set.id)) continue
    seenIds.add(set.id)
    sets.push(set)
    if (sets.length >= CODE_WORKING_SET_MAX_SETS) break
  }
  const rawActiveId = typeof record.activeId === 'string' ? record.activeId.trim() : ''
  const activeId = rawActiveId && sets.some((set) => set.id === rawActiveId) ? rawActiveId : null
  return { version: CODE_WORKING_SETS_VERSION, sets, activeId }
}

export function createWorkingSetId(): string {
  return `ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 新增或整条替换工作集；越界/无效输入返回原 state。 */
export function upsertWorkingSet(state: WorkingSetsState, set: WorkingSet): WorkingSetsState {
  const normalized = normalizeWorkingSet(set)
  if (!normalized) return state
  const index = state.sets.findIndex((item) => item.id === normalized.id)
  if (index < 0) {
    if (state.sets.length >= CODE_WORKING_SET_MAX_SETS) return state
    return { ...state, sets: [...state.sets, normalized] }
  }
  if (state.sets[index].name === normalized.name && state.sets[index].paths.join('\n') === normalized.paths.join('\n')) return state
  const next = [...state.sets]
  next[index] = normalized
  return { ...state, sets: next }
}

export type WorkingSetAppendResult = { state: WorkingSetsState; added: number; skipped: number }

/**
 * 把一组路径追加到已有工作集：按 normalizeDroppedPaths 口径去重（目录带尾斜杠），
 * 受单集路径上限约束。找不到 id 返回 null；重复/超容量的路径计入 skipped 供 UI 提示。
 */
export function appendWorkingSetPaths(state: WorkingSetsState, id: string, paths: readonly string[]): WorkingSetAppendResult | null {
  const set = state.sets.find((item) => item.id === id)
  if (!set) return null
  const incoming = normalizeDroppedPaths(paths)
  const existing = new Set(set.paths)
  const fresh = incoming.filter((path) => !existing.has(path))
  const available = Math.max(0, CODE_WORKING_SET_MAX_PATHS_PER_SET - set.paths.length)
  const accepted = fresh.slice(0, available)
  const skipped = incoming.length - accepted.length
  if (accepted.length === 0) return { state, added: 0, skipped }
  const updated = upsertWorkingSet(state, { ...set, paths: [...set.paths, ...accepted] })
  if (updated === state) return { state, added: 0, skipped: incoming.length }
  return { state: updated, added: accepted.length, skipped }
}

export function deleteWorkingSet(state: WorkingSetsState, id: string): WorkingSetsState {
  if (!state.sets.some((set) => set.id === id)) return state
  return {
    ...state,
    sets: state.sets.filter((set) => set.id !== id),
    activeId: state.activeId === id ? null : state.activeId,
  }
}

export function renameWorkingSet(state: WorkingSetsState, id: string, name: string): WorkingSetsState {
  const nextName = normalizeName(name)
  if (!nextName) return state
  const set = state.sets.find((item) => item.id === id)
  if (!set || set.name === nextName) return state
  return upsertWorkingSet(state, { ...set, name: nextName })
}

export function setActiveWorkingSet(state: WorkingSetsState, id: string | null): WorkingSetsState {
  if (id !== null && !state.sets.some((set) => set.id === id)) return state
  if (state.activeId === id) return state
  return { ...state, activeId: id }
}

export function getActiveWorkingSet(state: WorkingSetsState): WorkingSet | null {
  return state.sets.find((set) => set.id === state.activeId) ?? null
}

/** 批量替换（管理弹窗保存）：保留仍存在的激活 id，其余走统一归一化。 */
export function replaceWorkingSets(state: WorkingSetsState, sets: readonly WorkingSet[]): WorkingSetsState {
  return normalizeWorkingSetsState({ version: CODE_WORKING_SETS_VERSION, sets, activeId: state.activeId })
}

/** 从右侧工作区面板聚合出一组去重路径（file→relativePath，folder→relativePaths；终端面板不产路径）。 */
export function collectPanelPaths(panels: readonly CodeWorkspacePanel[]): string[] {
  const paths: string[] = []
  for (const panel of panels) {
    if (panel.kind === 'file') paths.push(panel.relativePath)
    else if (panel.kind === 'folder') paths.push(...panel.relativePaths)
  }
  return normalizeDroppedPaths(paths)
}

/** 从右键选区快照聚合路径：目录补尾斜杠，供 buildSelectionScopedTreeNodes 保留整棵子树。 */
export function collectSelectionPaths(items: readonly { relativePath: string; kind?: 'file' | 'directory' }[]): string[] {
  return normalizeDroppedPaths(
    items.map((item) => {
      const path = item.relativePath
      if (item.kind === 'directory' && !path.endsWith('/')) return `${path}/`
      return path
    }),
  )
}

export type WorkingSetScope = {
  files: Set<string>
  dirs: string[]
}

/** 把工作集路径归一化为「文件集合 + 目录集合」，供显示范围判定复用。空集返回 null。 */
export function buildWorkingSetScope(entries: readonly string[] | null | undefined): WorkingSetScope | null {
  if (!entries || entries.length === 0) return null
  const files = new Set<string>()
  const dirs: string[] = []
  for (const raw of entries) {
    const entry = normalizeWorkspaceEntryPath(raw)
    if (!entry) continue
    if (entry.endsWith('/')) dirs.push(entry.slice(0, -1))
    else files.add(entry)
  }
  if (files.size === 0 && dirs.length === 0) return null
  return { files, dirs }
}

/**
 * 工作集显示范围判定（同一棵项目树，只决定某节点是否可见，不克隆/不改造节点）。
 * - 文件：本身被选中，或位于某个选中目录内 → 可见
 * - 目录：本身被选中、位于某个选中目录内，或是通向某个选中项的祖先 → 可见
 */
export function isNodeInWorkingSetScope(scope: WorkingSetScope, node: { relativePath: string; kind: ProjectFileNode['kind'] }): boolean {
  const path = node.relativePath
  if (scope.dirs.some((dir) => path === dir || path.startsWith(`${dir}/`))) return true
  if (node.kind === 'file') return scope.files.has(path)
  const prefix = `${path}/`
  for (const file of scope.files) {
    if (file.startsWith(prefix)) return true
  }
  return scope.dirs.some((dir) => dir.startsWith(prefix))
}
