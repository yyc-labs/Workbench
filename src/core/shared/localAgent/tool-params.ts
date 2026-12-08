import type { LocalAgentToolParam } from './types'

/**
 * 工具调用参数摘要（单一事实来源）：把一次调用的关键参数压成一行小字。
 * 主进程在工具开始时用它填 `tool.params`，渲染层和流式预览都直接展示，
 * 这样工具还在跑的时候卡片里就有「在读哪个文件 / 跑什么命令 / 打开哪个网址」。
 */

/** 单个参数值的最长展示字符数：再长就截断，保持一行摘要的密度。 */
const MAX_VALUE_CHARS = 72

/** 一行摘要最多展示几个参数，其余省略。 */
const MAX_PARAMS = 4

/** 这些参数不展示：sha256 是噪音，正文类参数只会在卡片上糊一大段代码。 */
const HIDDEN_PARAM_NAMES = new Set(['expectedSha256', 'content', 'oldText', 'newText', 'body'])

/**
 * 各工具的参数展示顺序：第一条是主目标（路径 / 命令 / 网址 / 任务 id），
 * 其余是让人一眼看懂这次调用在做什么的关键参数。新增工具时在这里补一行。
 */
const TOOL_PARAM_ORDER: Record<string, readonly string[]> = {
  list_files: ['path', 'depth'],
  read_file: ['path', 'tail', 'startLine', 'endLine', 'count'],
  read_image: ['path'],
  read_skill: ['id', 'file'],
  ask_user: ['questions'],
  run_subagent: ['goal', 'context'],
  search_text: ['path', 'query', 'regex', 'includeGlobs', 'caseSensitive', 'filesOnly'],
  update_plan: ['items'],
  write_file: ['path', 'mode'],
  edit_file: ['path', 'edits'],
  replace_in_file: ['path', 'edits'],
  patch_file: ['path', 'ops'],
  delete_file: ['path'],
  run_command: ['command', 'cwd', 'timeoutSec', 'reason'],
  app_git_diff: ['path'],
  app_read_requirement: ['id'],
  app_search_transcripts: ['query', 'limit'],
  app_manage_run_task: ['action', 'taskId'],
  app_list_run_tasks: [],
  app_start_run_task: ['taskId'],
  app_stop_run_task: ['taskId'],
  app_get_run_task_output: ['taskId'],
  browser_navigate: ['url'],
  browser_open_file: ['path', 'hash'],
  browser_snapshot: [],
  browser_click: ['ref', 'role', 'name', 'doubleClick'],
  browser_type: ['ref', 'text', 'submit'],
  browser_press_key: ['key'],
  browser_select_option: ['ref', 'values'],
  browser_hover: ['ref'],
  browser_scroll: ['direction', 'amount'],
  browser_wait_for: ['text', 'ref', 'loadState', 'timeoutMs'],
  browser_screenshot: ['ref', 'fullPage'],
  browser_tabs: ['action', 'tabId', 'url'],
  browser_close: [],
}

/** 未登记的工具（外部 MCP 等）：先按这些常见键猜，再按调用里的实际顺序补。 */
const DEFAULT_PARAM_ORDER: readonly string[] = ['path', 'command', 'query', 'url', 'goal', 'taskId', 'id', 'ref', 'key', 'name', 'action', 'direction', 'mode', 'depth', 'limit', 'timeoutSec', 'amount', 'text']

/** 该工具的参数展示顺序；流式预览也按这个顺序从半成品参数里抠值。 */
export function localAgentToolParamKeys(name: string): readonly string[] {
  return TOOL_PARAM_ORDER[name] ?? DEFAULT_PARAM_ORDER
}

/** 参数值压成一行并截断；返回 null 表示这个值不值得展示（空串、对象等）。 */
export function formatLocalAgentToolParamValue(key: string, value: unknown): string | null {
  if (HIDDEN_PARAM_NAMES.has(key)) return null
  if (typeof value === 'string') return clipValue(value.replace(/\s+/g, ' ').trim())
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) {
    // 字符串数组（globs / 选项值）直接列出来更有用；对象数组只报条数（例如 patch ops）。
    const joined = value.length > 0 && value.every((item) => typeof item === 'string') ? (value as string[]).join(',') : ''
    return joined ? clipValue(joined) : String(value.length)
  }
  return null
}

function clipValue(text: string): string | null {
  if (!text) return null
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS - 1)}…` : text
}

/** 把一次调用的参数压成最多 MAX_PARAMS 条摘要；第一条即目标。 */
export function summarizeLocalAgentToolParams(name: string, args: unknown): LocalAgentToolParam[] {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return []
  const record = args as Record<string, unknown>
  const params: LocalAgentToolParam[] = []
  const used = new Set<string>()
  const push = (key: string) => {
    if (params.length >= MAX_PARAMS || used.has(key) || HIDDEN_PARAM_NAMES.has(key)) return
    used.add(key)
    const value = formatLocalAgentToolParamValue(key, record[key])
    if (value) params.push({ name: key, value })
  }
  for (const key of localAgentToolParamKeys(name)) push(key)
  // 登记表没覆盖到的参数（外部工具、新加的参数）：按调用里的顺序补上，别让卡片空着。
  if (params.length === 0) for (const key of Object.keys(record)) push(key)
  return params
}
