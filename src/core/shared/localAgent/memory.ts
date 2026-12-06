/**
 * 记忆的格式、索引与提示词段落：**纯函数 + 常量，无 Node/Electron 依赖**，便于单测。
 *
 * 记忆是一份属于 Agent 的资料：正文留在 Markdown 文件里，进系统提示词的只有标题索引。
 * 项目记忆 → `<项目>/.yworkbench/memory/MEMORY.md`；用户记忆 → `<home>/.yworkbench/agent-memory/MEMORY.md`。
 */

import { RUN_TASK_CONFIG_DIR_NAME } from '../runTasks'

export const MEMORY_DIR_NAME = 'memory'
export const MEMORY_FILE_NAME = 'MEMORY.md'
/** 用户记忆相对 home 的目录段：`<home>/.yworkbench/agent-memory/`。 */
export const USER_MEMORY_HOME_SEGMENTS = [RUN_TASK_CONFIG_DIR_NAME, 'agent-memory'] as const
export const MEMORY_DIR_IGNORE_FILE_NAME = '.gitignore'
/** 与 `.yworkbench/requirements/` 同款：目录内全部忽略，只留 ignore 文件本身。 */
export const MEMORY_DIR_IGNORE_CONTENT = '*\n!.gitignore\n'

/** 索引预算：最多 20 条，每条标题最多 120 字符。 */
export const MAX_MEMORY_INDEX_ENTRIES = 20
export const MAX_MEMORY_INDEX_TITLE_CHARS = 120

export interface LocalAgentMemoryEntry {
  /** 标题即那条记忆（`## ` 之后的一行）。 */
  title: string
  /** 标题之后的正文：为什么这么决定、证据、边界。 */
  body: string
  /** 标题下紧邻的 HTML 注释里的机器字段，如 `<!-- tags: a, b; kind: decision -->`。 */
  meta: Record<string, string>
}

const FENCE_PATTERN = /^\s{0,3}(```|~~~)/
const HEADING_PATTERN = /^##[ \t]+(.*)$/

/** 项目记忆文件路径（与需求池一致：挂在项目内的 `.yworkbench/` 下，用 `/` 拼接）。 */
export function projectMemoryFilePath(projectPath: string): string {
  return `${projectPath.replace(/[\\/]+$/, '')}/${RUN_TASK_CONFIG_DIR_NAME}/${MEMORY_DIR_NAME}/${MEMORY_FILE_NAME}`
}

export function userMemoryFilePath(homeDir: string): string {
  return `${homeDir.replace(/[\\/]+$/, '')}/${USER_MEMORY_HOME_SEGMENTS.join('/')}/${MEMORY_FILE_NAME}`
}

function parseMetaAttributes(raw: string): Record<string, string> {
  const meta: Record<string, string> = {}
  for (const part of raw.split(';')) {
    const separator = part.indexOf(':')
    if (separator <= 0) continue
    const key = part.slice(0, separator).trim().toLowerCase()
    const value = part.slice(separator + 1).trim()
    if (key && value) meta[key] = value
  }
  return meta
}

/**
 * 标题下第一行非空内容若是 `<!-- ... -->`，按 `key: value; key2: value2` 解析成机器字段并从正文移出；
 * 否则整段都算正文。字段是可选的，缺失不影响任何行为。
 */
function splitMeta(lines: string[]): { meta: Record<string, string>; body: string } {
  let firstIndex = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim()) {
      firstIndex = index
      break
    }
  }
  if (firstIndex < 0) return { meta: {}, body: '' }
  const trimmed = lines[firstIndex].trim()
  if (!trimmed.startsWith('<!--') || !trimmed.endsWith('-->')) return { meta: {}, body: lines.join('\n').trim() }
  const meta = parseMetaAttributes(trimmed.slice(4, -3))
  const rest = lines.slice(firstIndex + 1)
  while (rest.length > 0 && !rest[0].trim()) rest.shift()
  return { meta, body: rest.join('\n').trim() }
}

/**
 * 解析一份记忆文档：只有行首 `## ` 是结构；首个 `## ` 之前是文件头，忽略。
 * fenced code block 内的 `## ` 不算标题（正文里贴一段 Markdown 示例不会凭空多出一条记忆）。
 */
export function parseMemoryDocument(markdown: string): LocalAgentMemoryEntry[] {
  const entries: LocalAgentMemoryEntry[] = []
  let fence: string | null = null
  let title: string | null = null
  let bodyLines: string[] = []

  const flush = (): void => {
    if (title === null) return
    const lines = bodyLines
    while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop()
    const { meta, body } = splitMeta(lines)
    entries.push({ title, body, meta })
    title = null
    bodyLines = []
  }

  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = FENCE_PATTERN.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (fence === null) fence = marker
      else if (marker === fence) fence = null
      if (title !== null) bodyLines.push(line)
      continue
    }
    if (fence === null) {
      const heading = HEADING_PATTERN.exec(line)
      if (heading) {
        flush()
        title = heading[1].trim()
        continue
      }
    }
    if (title !== null) bodyLines.push(line)
  }
  flush()
  return entries.filter((entry) => entry.title.length > 0)
}

function truncateTitle(title: string, maxChars: number): string {
  const normalized = title.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`
}

export interface LocalAgentMemoryIndex {
  lines: string[]
  /** 因预算被省略的条数；>0 时提示「剩下的在文件里」。 */
  omitted: number
}

/** 索引 = 按文件顺序取前 N 条标题。**顺序就是优先级**，没有打分。 */
export function buildMemoryIndex(entries: readonly LocalAgentMemoryEntry[], options?: { maxEntries?: number; maxTitleChars?: number }): LocalAgentMemoryIndex {
  const maxEntries = Math.max(0, options?.maxEntries ?? MAX_MEMORY_INDEX_ENTRIES)
  const maxTitleChars = Math.max(1, options?.maxTitleChars ?? MAX_MEMORY_INDEX_TITLE_CHARS)
  const visible = entries.slice(0, maxEntries)
  return {
    lines: visible.map((entry) => truncateTitle(entry.title, maxTitleChars)),
    omitted: Math.max(0, entries.length - visible.length),
  }
}

export interface LocalAgentMemorySectionInput {
  projectPath: string
  homeDir: string
  projectEntries: readonly LocalAgentMemoryEntry[]
  userEntries: readonly LocalAgentMemoryEntry[]
}

function indexLines(prefix: string, index: LocalAgentMemoryIndex, total: number): string[] {
  const head = [`${prefix} memory index (${total} ${total === 1 ? 'entry' : 'entries'}):`]
  if (index.lines.length === 0) return [...head, '- (none)']
  const lines = head.concat(index.lines.map((line) => `- [${prefix}] ${line}`))
  if (index.omitted > 0) lines.push(`- … ${index.omitted} more entries in the file`)
  return lines
}

/**
 * 记忆段（system 部分）：怎么写记忆。
 *
 * 纯常量、与项目无关，也不包含任何记忆内容：system prompt 排在最前，只要里面出现
 * 项目相关或随数据变化的字符串，后面 5k+ token 的工具定义就会一起作废。
 * 两个文件的位置与两份索引因此全部拆到 `buildMemoryRecordsSection`（进项目上下文消息）。
 *
 * 即使一条记忆都没有也要输出：模型需要知道「有这么个地方、该怎么写」，
 * 否则记忆永远不会被创建出来。
 */
export function buildMemoryUsageRules(): string {
  return [
    'Memory (durable notes that belong to the agent, not to the project rules):',
    '- Memory lives in two files: project memory (this repository only, git-ignored) and user memory (about the person, every project). Both file paths and their indexes are listed in the fixed project context message that opens the conversation.',
    '- That index was read when this conversation started and it can be stale: the user, another session, or your own memory_save may have changed the file since. The file is the authority and the index is only a hint: read the file before acting on a memory, and whenever the user mentions memory.',
    '- Writing: prefer memory_save (one call, same title updates in place). If you edit the file directly, append a `## ` section. Either way the heading is the rule (one imperative sentence, <=200 chars) and the body is why/evidence. No code blocks, no logs, no secrets.',
    '- Write only durable facts the user asked you to remember or confirmed ("以后都…" "记住…" "别再…" "这个项目里…"). A one-off task instruction is not memory. Conclusions inferred from code are not memory until the user confirms.',
    '- User memory is global and about the person: write it only when the user explicitly asks you to remember a preference, and ask first when unsure. Project memory is local and git-ignored; when a fact should be shared with the team, propose moving it to AGENTS.md instead of editing AGENTS.md yourself.',
    '- Rules in AGENTS.md win over memory; project memory wins over user memory.',
    '- Do not quote memory lines back to the user unless they ask.',
  ].join('\n')
}

export interface LocalAgentMemoryRecordsInput {
  projectPath: string
  homeDir: string
  projectEntries: readonly LocalAgentMemoryEntry[]
  userEntries: readonly LocalAgentMemoryEntry[]
}

/**
 * 记忆段（项目上下文部分）：两个文件的位置 + 两份索引。
 *
 * 它随「项目」和「用户记忆内容」变化，所以必须待在项目上下文那条消息里，不能回 system。
 */
export function buildMemoryRecordsSection(input: LocalAgentMemoryRecordsInput): string {
  return [
    `- Project memory: ${projectMemoryFilePath(input.projectPath)}`,
    ...indexLines('project', buildMemoryIndex(input.projectEntries), input.projectEntries.length),
    `- User memory (all projects): ${userMemoryFilePath(input.homeDir)}`,
    ...indexLines('user', buildMemoryIndex(input.userEntries), input.userEntries.length),
  ].join('\n')
}

/** 兼容入口：使用说明 + 位置与索引拼成一段（旧调用方与单段断言用）。 */
export function buildMemorySection(input: LocalAgentMemorySectionInput): string {
  return [buildMemoryUsageRules(), '', buildMemoryRecordsSection(input)].join('\n')
}

/** 一条记忆允许的长度上限：标题是一句话，正文是几行理由。 */
export const MAX_MEMORY_ENTRY_TITLE_CHARS = 200
export const MAX_MEMORY_ENTRY_BODY_CHARS = 2000

/** 写入闸：命中即拒写（不打印原文，避免把密钥回显到对话里）。 */
const SECRET_PATTERNS: readonly RegExp[] = [/\bsk-[A-Za-z0-9_-]{16,}/, /\bghp_[A-Za-z0-9]{20,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\b(password|passwd|api[_-]?key|secret|access[_-]?token)\s*[:=]\s*\S{8,}/i]

const CODE_FENCE_PATTERN = /(^|\n)\s{0,3}(```|~~~)/

/** 同标题视为同一条：比对时忽略大小写与全部空白差异，避免“差不多的一句话”堆成两条。 */
export function memoryEntryTitleKey(title: string): string {
  return title.replace(/\s+/g, '').toLowerCase()
}

/** 新建记忆文件的头（只在文件不存在时用）。 */
export function buildEmptyMemoryDocument(scope: 'project' | 'user'): string {
  const heading = scope === 'project' ? '# 项目记忆' : '# 用户记忆'
  const hint = scope === 'project' ? '一条一节。标题 = 能直接执行的一句话；正文写为什么/证据。项目记忆默认不进 git。' : '一条一节。标题 = 能直接执行的一句话；正文写为什么。这里放的是关于“人”的跨项目偏好。'
  return `${heading}\n\n<!-- ${hint} -->\n`
}

export type LocalAgentMemoryValidation = { ok: true; title: string; body: string } | { ok: false; error: string }

/**
 * 写入前的三道闸：形状（一句话标题 + 短正文）、无代码块、不写密钥。
 * 工具层与测试共用同一份规则，避免两边校得不一样。
 */
export function validateMemoryEntry(input: { title: string; body?: string }): LocalAgentMemoryValidation {
  const rawTitle = typeof input.title === 'string' ? input.title : ''
  // 标题是一条索引：换行会把它拆成两条记忆，所以在这里就拦住，让正文承接细节。
  if (/[\r\n]/.test(rawTitle.trim())) return { ok: false, error: 'title must be a single line; move the details into body' }
  const title = rawTitle.replace(/\s+/g, ' ').trim()
  if (!title) return { ok: false, error: 'title is required' }
  if (title.length > MAX_MEMORY_ENTRY_TITLE_CHARS) return { ok: false, error: `title is longer than ${MAX_MEMORY_ENTRY_TITLE_CHARS} characters; keep it to one sentence` }
  const body = typeof input.body === 'string' ? input.body.replace(/\r\n?/g, '\n').trim() : ''
  if (body.length > MAX_MEMORY_ENTRY_BODY_CHARS) return { ok: false, error: `body is longer than ${MAX_MEMORY_ENTRY_BODY_CHARS} characters; store the conclusion, not the evidence dump` }
  if (CODE_FENCE_PATTERN.test(title) || CODE_FENCE_PATTERN.test(body)) return { ok: false, error: 'memory must not contain code blocks; describe the rule in one sentence instead' }
  const combined = `${title}\n${body}`
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(combined)) return { ok: false, error: 'memory looks like it contains a secret (key/token/password); do not store secrets' }
  }
  return { ok: true, title, body }
}

interface MemoryEntrySpan {
  titleKey: string
  /** 标题行下标。 */
  start: number
  /** 该节结束下标（不含）；尾部空行不计入，保住节间间距。 */
  end: number
}

function scanEntrySpans(lines: readonly string[]): MemoryEntrySpan[] {
  const spans: MemoryEntrySpan[] = []
  let fence: string | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fenceMatch = /^\s{0,3}(```|~~~)/.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      if (fence === null) fence = marker
      else if (marker === fence) fence = null
      continue
    }
    if (fence !== null) continue
    const heading = /^##[ \t]+(.*)$/.exec(line)
    if (!heading) continue
    const previous = spans[spans.length - 1]
    if (previous) {
      let end = index
      while (end > previous.start + 1 && !lines[end - 1].trim()) end -= 1
      previous.end = end
    }
    spans.push({ titleKey: memoryEntryTitleKey(heading[1]), start: index, end: lines.length })
  }
  return spans
}

/**
 * 同标题就地更新，否则追加到文末。纯函数：只负责文本，落盘由调用方处理。
 * 保持文件头（首个 `## ` 之前的内容）与其它条目原样，末尾统一收一个换行。
 */
export function upsertMemoryEntry(markdown: string, input: { title: string; body?: string }): { markdown: string; updated: boolean } {
  const title = input.title.replace(/\s+/g, ' ').trim()
  const body = (input.body ?? '').replace(/\r\n?/g, '\n').trim()
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop()
  const section = body ? [`## ${title}`, '', body] : [`## ${title}`]
  const key = memoryEntryTitleKey(title)
  const hit = scanEntrySpans(lines).find((span) => span.titleKey === key)
  if (hit) {
    lines.splice(hit.start, hit.end - hit.start, ...section)
    return { markdown: `${lines.join('\n')}\n`, updated: true }
  }
  if (lines.length > 0) lines.push('')
  lines.push(...section)
  return { markdown: `${lines.join('\n')}\n`, updated: false }
}
