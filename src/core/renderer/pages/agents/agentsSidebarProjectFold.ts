/**
 * 侧栏项目折叠偏好：哪些项目展开、哪些项目开着「显示全部会话」，重开窗口 / 切页回来沿用。
 * 只存项目 id 列表，不在读取时校验项目是否存在：项目暂时移出工作区、之后加回来时仍按原样展开。
 */
const EXPANDED_PROJECTS_KEY = 'app:agents-sidebar-expanded-projects'
const FULL_THREAD_PROJECTS_KEY = 'app:agents-sidebar-full-thread-projects'

/** 上限：偏好记录不该无限增长，超出部分按出现顺序丢弃。 */
const MAX_FOLD_IDS = 500

/** 归一化 id 列表：只留非空字符串、去重、截断；非法输入按空列表处理。 */
export function normalizeAgentsSidebarFoldIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id) continue
    ids.add(id)
    if (ids.size >= MAX_FOLD_IDS) break
  }
  return [...ids]
}

function readFoldIds(key: string): string[] {
  try {
    if (typeof window === 'undefined') return []
    const raw = window.localStorage.getItem(key)
    if (!raw) return []
    return normalizeAgentsSidebarFoldIds(JSON.parse(raw))
  } catch {
    // 记录损坏或 localStorage 不可用（隐私模式等）：按「没有展开过」处理，侧栏照常可用。
    return []
  }
}

function saveFoldIds(key: string, ids: Iterable<string>): void {
  try {
    if (typeof window === 'undefined') return
    const list = normalizeAgentsSidebarFoldIds([...ids])
    // 空列表就清掉记录，不留一条没有意义的空数组。
    if (list.length === 0) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, JSON.stringify(list))
  } catch {
    // 写入失败时静默忽略：偏好只在本次会话内生效。
  }
}

/** 上次展开过的项目 id。 */
export function readAgentsSidebarExpandedProjects(): string[] {
  return readFoldIds(EXPANDED_PROJECTS_KEY)
}

/** 保存展开过的项目 id；空列表清掉记录。 */
export function saveAgentsSidebarExpandedProjects(ids: Iterable<string>): void {
  saveFoldIds(EXPANDED_PROJECTS_KEY, ids)
}

/** 上次开着「显示全部会话」的项目 id。 */
export function readAgentsSidebarFullThreadProjects(): string[] {
  return readFoldIds(FULL_THREAD_PROJECTS_KEY)
}

/** 保存开着「显示全部会话」的项目 id；空列表清掉记录。 */
export function saveAgentsSidebarFullThreadProjects(ids: Iterable<string>): void {
  saveFoldIds(FULL_THREAD_PROJECTS_KEY, ids)
}
