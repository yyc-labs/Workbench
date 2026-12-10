import type { CachedFileEntry } from '../services/local-store/types'

/**
 * 手机端「项目树」的分组规则（纯函数，页面只持有状态）。
 *
 * 背景：远程目录列表由主进程按「目录在前 + 名字升序」返回，于是 `.git`、`.claude`、
 * `node_modules` 这类噪音目录永远占满手机首屏，真正要点的 `src` / `docs` 反而要滑一屏。
 * 这里把一层目录拆成三份：
 * 1. 隐藏项：点号开头，或构建/依赖产物目录 —— 默认收进一行「隐藏项 · N」；
 * 2. 文件夹：可直接进入的目录；
 * 3. 文件：可预览的文件。
 *
 * 只做名字层面的判断与排序，不访问缓存也不发请求，方便页面复用同一次计算结果。
 */

/** 构建/依赖产物目录：手机上没有查看价值，和小写目录名比较。 */
const NOISY_DIRECTORY_NAMES = new Set(['node_modules', 'bower_components', 'jspm_packages', 'dist', 'build', 'out', 'release', 'coverage', 'target', 'vendor', 'pods', 'deriveddata', '__pycache__', '.next', '.nuxt', '.output', '.turbo', '.cache'])

export type FileEntryGroups = {
  directories: CachedFileEntry[]
  files: CachedFileEntry[]
  hidden: CachedFileEntry[]
}

/** 点号开头或已知噪音目录：默认折叠，不占首屏。 */
export function isHiddenEntry(entry: CachedFileEntry): boolean {
  if (entry.name.startsWith('.')) return true
  return entry.kind === 'directory' && NOISY_DIRECTORY_NAMES.has(entry.name.toLowerCase())
}

/** 过滤词归一：去首尾空格并转小写，空串表示不过滤。 */
export function normalizeFileQuery(query: string): string {
  return query.trim().toLowerCase()
}

/**
 * 一层目录 → 三个分组。
 *
 * 过滤词只匹配名字（不区分大小写），命中后保持服务端顺序；
 * 隐藏项也参与匹配，页面在搜索时会把「隐藏项」自动展开，避免用户搜到却看不见。
 */
export function groupFileEntries(entries: readonly CachedFileEntry[], query: string): FileEntryGroups {
  const keyword = normalizeFileQuery(query)
  const matched = keyword ? entries.filter((entry) => entry.name.toLowerCase().includes(keyword)) : entries
  const groups: FileEntryGroups = { directories: [], files: [], hidden: [] }
  for (const entry of matched) {
    if (isHiddenEntry(entry)) groups.hidden.push(entry)
    else if (entry.kind === 'directory') groups.directories.push(entry)
    else groups.files.push(entry)
  }
  return groups
}

/** 分组后仍有内容的条目数：用于「共 N 项」与空结果判断。 */
export function countGroupedEntries(groups: FileEntryGroups): number {
  return groups.directories.length + groups.files.length + groups.hidden.length
}

export type FileCrumb = {
  /** 在目录栈里的位置；点它就把栈截到这个位置。 */
  index: number
  label: string
  /** 被折叠掉的中间层级：点一下展开完整路径。 */
  ellipsis?: boolean
}

/**
 * 面包屑收敛：手机上横向滚动很别扭，深层路径默认只留「根 + … + 末两级」。
 * `expanded` 由页面持有，点「…」时传 true 展示全部层级。
 */
export function buildFileCrumbs(stack: readonly string[], projectName: string, options: { expanded?: boolean; maxVisible?: number } = {}): FileCrumb[] {
  const maxVisible = Math.max(2, options.maxVisible ?? 3)
  const crumbs: FileCrumb[] = stack.map((path, index) => ({
    index,
    label: index === 0 ? projectName : baseNameOfPath(path),
  }))
  if (options.expanded || crumbs.length <= maxVisible + 1) return crumbs
  // 少留一级给「…」，保证收起后仍然能在首屏点回上一级。
  const tail = crumbs.slice(crumbs.length - (maxVisible - 1))
  return [crumbs[0], { index: crumbs[crumbs.length - maxVisible].index, label: '…', ellipsis: true }, ...tail]
}

function baseNameOfPath(path: string): string {
  const index = path.lastIndexOf('/')
  return index < 0 ? path : path.slice(index + 1)
}

const SHOW_HIDDEN_KEY = 'wb.files.showHidden'
const LAST_DIR_PREFIX = 'wb.files.lastDir.'

/** 隐藏项开关的偏好：读不到就按「折叠」处理，不影响浏览。 */
export function readShowHiddenPreference(): boolean {
  try {
    return window.localStorage.getItem(SHOW_HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}

export function writeShowHiddenPreference(value: boolean): void {
  try {
    window.localStorage.setItem(SHOW_HIDDEN_KEY, value ? '1' : '0')
  } catch {
    // localStorage 不可用（隐私模式）时只是不记忆，功能本身不受影响。
  }
}

/** 每个项目上次停留的目录：回到文件页时直接停在原处，不必从根重走。 */
export function readLastDirectory(projectId: string): string[] | null {
  try {
    const raw = window.localStorage.getItem(`${LAST_DIR_PREFIX}${projectId}`)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const stack = parsed.filter((item): item is string => typeof item === 'string')
    if (stack.length === 0 || stack[0] !== '') return null
    return stack
  } catch {
    return null
  }
}

export function writeLastDirectory(projectId: string, stack: readonly string[]): void {
  try {
    if (stack.length <= 1) window.localStorage.removeItem(`${LAST_DIR_PREFIX}${projectId}`)
    else window.localStorage.setItem(`${LAST_DIR_PREFIX}${projectId}`, JSON.stringify(stack))
  } catch {
    // 同上：记不住位置不影响浏览。
  }
}
