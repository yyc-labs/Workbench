/**
 * Handoff service (plan 20 stage 7, D11/v2 ⑧).
 *
 * Delivery protocol (five steps from review, verbatim contract):
 *  1. build a size-limited, sanitized context package (focused ≤ 8KB digest;
 *     full = file reference + reachability check — never a bare path when the
 *     target environment cannot read it);
 *  2. the target runtime receives it through a SUPPORTED mechanism
 *     (prompt-injection / startup-file / manual fallback);
 *  3. delivery state + mechanism are recorded;
 *  4. a verifiable load signal or explicit user action confirms;
 *  5. unverifiable → shown as awaiting confirmation, never assumed loaded.
 *
 * State lives in a SEPARATE handoff.db (P0-2): workflow records cannot be
 * rebuilt from CLI source files, so cache recovery never touches them.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AGENT_DISPATCH_ID_PATTERN, buildAgentHandoffLoadPrompt } from '../../../../shared/agentHistory/dispatchMarker'
import type { AgentHistoryAgent } from '../../../../shared/types/agentHistory'
import type { AgentHistoryHandoffCreateArgs, AgentHistoryHandoffMechanism, AgentHistoryHandoffPackageResult, AgentHistoryHandoffRecord, AgentHistoryHandoffStatus } from '../../../../shared/types/agentHistoryHandoff'
import type { AgentHistoryCache } from '../cache/db'
import { isSystemInjectedText } from '../providers/shared/row-shapes'
import type { AgentHistoryLoadConfig } from '../scan-service'

/** 近期对话摘要预算（原始诉求另算，不与它抢）。 */
const FOCUSED_MAX_BYTES = 8 * 1024
const OPENING_MAX_CHARS = 6000
const PACKAGE_MAX_CHARS = 16 * 1024
/** 全文包的正文预算：超长会话从最早的消息开始省略，避免把包写成几十 MB（且不超过读包闸）。 */
const FULL_TRANSCRIPT_MAX_CHARS = 1_500_000
/** 读包上限：按构造远小于此，留一道闸防手改过的包把渲染层撑爆。 */
const PACKAGE_READ_MAX_BYTES = 8 * 1024 * 1024

export interface AgentHistoryHandoffDeps {
  loadConfig: AgentHistoryLoadConfig
  cache: AgentHistoryCache | null
  /** userData dir for the handoff db + package files. */
  getStorageDir: () => string
  /** Detect whether the TARGET environment can read a given path (full-mode reachability). */
  canTargetRead: (targetProjectId: string, filePath: string) => boolean
  /**
   * 读源会话的第一条用户消息（原始诉求）。走 scan-service 的全文读取链路；
   * provider 不支持或文件读不到时返回 null，摘要层再降级到预览并写明。
   */
  readOpeningUserMessage?: (input: { projectId: string; sessionKey: string; agent: AgentHistoryAgent }) => Promise<string | null>
  /** 全文形态的包内容：按时间顺序的全部消息；provider 不支持或读取失败时返回 null，摘要降级。 */
  readFullTranscript?: (input: { projectId: string; sessionKey: string; agent: AgentHistoryAgent; maxChars?: number; skipInjected?: boolean }) => Promise<{ messages: { role: string; text: string; timestamp?: string | null }[]; truncated: boolean; omittedEvents?: number } | null>
  /**
   * Prompt-injection delivery: start the target CLI in the target project with
   * an initial prompt that references the package file. Implemented through
   * the AI Runtime chain (args array; WSL targets degrade to manual).
   */
  startTargetRuntime?: (input: { projectId: string; agent: string; initialPrompt: string; autoApprove: boolean }) => Promise<boolean>
  /**
   * 目标能不能自动拉起。仅桌面端智能体（provider 声明没有命令行入口）为 false：
   * 直接按手动加载记账，不去盲试一个不存在的命令。
   */
  canAutoLaunch?: (agent: string) => boolean
}

interface HandoffDb {
  create(record: AgentHistoryHandoffRecord): void
  get(id: string): AgentHistoryHandoffRecord | null
  list(): AgentHistoryHandoffRecord[]
  updateStatus(id: string, status: AgentHistoryHandoffStatus): void
}

function openHandoffDb(dbPath: string): HandoffDb {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS handoffs (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      source_project_id TEXT NOT NULL,
      source_session_key TEXT NOT NULL,
      source_agent TEXT,
      source_title TEXT,
      target_agent TEXT NOT NULL,
      target_project_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      mechanism TEXT NOT NULL,
      status TEXT NOT NULL,
      package_path TEXT,
      auto_approve INTEGER NOT NULL DEFAULT 0,
      load_prompt TEXT,
      note TEXT
    );
  `)
  // auto_approve / note 是后加的列：老库缺就补，否则历史记录读出来字段为空。
  const ensureColumn = (name: string, declaration: string) => {
    const columns = db.prepare('PRAGMA table_info(handoffs)').all() as { name: string }[]
    if (!columns.some((column) => column.name === name)) db.exec(`ALTER TABLE handoffs ADD COLUMN ${name} ${declaration}`)
  }
  ensureColumn('auto_approve', 'INTEGER NOT NULL DEFAULT 0')
  ensureColumn('note', 'TEXT')
  ensureColumn('load_prompt', 'TEXT')
  const toRecord = (row: Record<string, unknown>): AgentHistoryHandoffRecord => ({
    id: String(row.id),
    createdAt: String(row.created_at),
    sourceProjectId: String(row.source_project_id),
    sourceSessionKey: String(row.source_session_key),
    sourceAgent: row.source_agent === null ? '' : String(row.source_agent),
    sourceTitle: row.source_title === null ? null : String(row.source_title),
    targetAgent: String(row.target_agent),
    targetProjectId: String(row.target_project_id),
    mode: String(row.mode) as AgentHistoryHandoffRecord['mode'],
    mechanism: String(row.mechanism) as AgentHistoryHandoffRecord['mechanism'],
    status: String(row.status) as AgentHistoryHandoffRecord['status'],
    packagePath: row.package_path === null ? null : String(row.package_path),
    autoApprove: Number(row.auto_approve ?? 0) === 1,
    note: row.note === null || row.note === undefined ? undefined : String(row.note),
    loadPrompt: row.load_prompt === null || row.load_prompt === undefined ? undefined : String(row.load_prompt),
  })
  return {
    create(record) {
      db.prepare(`INSERT INTO handoffs (id, created_at, source_project_id, source_session_key, source_agent, source_title, target_agent, target_project_id, mode, mechanism, status, package_path, auto_approve, note, load_prompt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        record.id,
        record.createdAt,
        record.sourceProjectId,
        record.sourceSessionKey,
        record.sourceAgent,
        record.sourceTitle,
        record.targetAgent,
        record.targetProjectId,
        record.mode,
        record.mechanism,
        record.status,
        record.packagePath,
        record.autoApprove ? 1 : 0,
        record.note ?? null,
        record.loadPrompt ?? null,
      )
    },
    get(id) {
      const row = db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id)
      return row ? toRecord(row) : null
    },
    list() {
      return db.prepare('SELECT * FROM handoffs ORDER BY created_at DESC').all().map(toRecord)
    },
    updateStatus(id, status) {
      db.prepare('UPDATE handoffs SET status = ? WHERE id = ?').run(status, id)
    },
  }
}

interface HandoffPackageView {
  title?: string | null
  agent?: string
  sessionId?: string | null
  cwd?: string | null
  branch?: string | null
  updatedAt?: string
  previewMessages?: { role: string; text: string }[]
}

interface PackageMessage {
  role: string
  text: string
  timestamp?: string | null
}

const WHERE_STOPPED_MESSAGE_LIMIT = 6
const WHERE_STOPPED_MESSAGE_MAX_CHARS = 400
const WHERE_STOPPED_MAX_CHARS = 4 * 1024
const WHERE_STOPPED_FAILURE_WINDOW = 40
const WHERE_STOPPED_FAILURE_MAX_CHARS = 300
const INDEX_MAX_ENTRIES = 40
const INDEX_ENTRY_MAX_CHARS = 80
const FAILURE_HINT = /error|failed|失败/i

function buildMetaLines(view: HandoffPackageView): string[] {
  const lines: string[] = []
  lines.push('- Source agent: ' + (view.agent ?? 'unknown'))
  // 可溯源三件套：会话 id 让目标环境能自己 resume/引用来源，项目与分支说明活原来在哪干的。
  if (view.sessionId) lines.push('- Source session id: ' + view.sessionId)
  if (view.cwd) lines.push('- Source project: ' + view.cwd)
  if (view.branch) lines.push('- Source branch: ' + view.branch)
  lines.push('- Last activity: ' + (view.updatedAt ?? 'unknown'))
  if (view.title) lines.push('- Session title: ' + view.title)
  return lines
}

function isInjectedMessage(message: PackageMessage): boolean {
  return message.role === 'system' && isSystemInjectedText(message.text)
}

function flattenLine(text: string, maxChars: number): string {
  const flattened = text.replace(/\s+/g, ' ').trim()
  return flattened.length > maxChars ? flattened.slice(0, maxChars) + '…' : flattened
}

/** 源会话里约定好的 `## Handoff brief` 块：取最后一次出现，到下一个 `## ` 标题或消息结束。 */
function extractHandoffBrief(messages: PackageMessage[]): string | null {
  const pattern = /(?:^|\n)##[ \t]+Handoff brief[ \t]*\r?\n([\s\S]*?)(?=\r?\n##[ \t]|$)/gi
  let found: string | null = null
  for (const message of messages) {
    for (const match of message.text.matchAll(pattern)) {
      const body = match[1]?.trim()
      if (body) found = body
    }
  }
  return found
}

/** 从正文里摘掉 `## Handoff brief` 块（已被提升到包顶时避免重复）。 */
function stripHandoffBrief(text: string): string {
  return text.replace(/(?:^|\n)##[ \t]+Handoff brief[ \t]*\r?\n[\s\S]*?(?=\r?\n##[ \t]|$)/gi, '').trim()
}

/**
 * 创建时填写优先，其次源会话约定块；两者皆无整节省略，不伪造摘要。
 * hoisted = 摘要来自会话正文，正文需要把该块摘掉（只取一次）。
 */
function resolveBrief(note: string | undefined, messages: PackageMessage[]): { lines: string[]; hoisted: boolean } {
  const fromNote = note?.trim()
  if (fromNote) return { lines: ['## Handoff brief', '', fromNote, ''], hoisted: false }
  const extracted = extractHandoffBrief(messages)
  if (!extracted) return { lines: [], hoisted: false }
  return { lines: ['## Handoff brief', '', extracted, ''], hoisted: true }
}

/** 收尾状态：跳过注入事件，取末 6 条实质消息 + 末 40 条里的最后失败线索；这一节永远存在。 */
function buildWhereStoppedLines(messages: PackageMessage[]): string[] {
  const substantive = messages.filter((message) => !isInjectedMessage(message))
  const recent = substantive.slice(-WHERE_STOPPED_MESSAGE_LIMIT)
  const entries: string[] = []
  let used = 0
  let omitted = 0
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const message = recent[index]
    const stamp = message.timestamp ? ' · ' + message.timestamp : ''
    const line = `- [${message.role}${stamp}] ${flattenLine(message.text, WHERE_STOPPED_MESSAGE_MAX_CHARS)}`
    // 预算从最早条目丢起，保住最新的收尾状态。
    if (entries.length > 0 && used + line.length > WHERE_STOPPED_MAX_CHARS) {
      omitted = index + 1
      break
    }
    entries.unshift(line)
    used += line.length + 1
  }
  const lines = ['## Where it stopped', '']
  if (entries.length > 0) lines.push(...entries)
  else lines.push('_No substantive conversation messages were captured in this package._')
  if (omitted > 0) lines.push('', `… ${omitted} earlier messages omitted`)
  const window = substantive.slice(-WHERE_STOPPED_FAILURE_WINDOW)
  for (let index = window.length - 1; index >= 0; index -= 1) {
    if (FAILURE_HINT.test(window[index].text)) {
      lines.push('', '- Last failure: ' + flattenLine(window[index].text, WHERE_STOPPED_FAILURE_MAX_CHARS))
      break
    }
  }
  lines.push('')
  return lines
}

/** 全量包的用户消息目录：只取首行、最多 40 条；重复指令是事实，不去重。 */
function buildIndexLines(messages: PackageMessage[]): string[] {
  const users = messages.filter((message) => message.role === 'user' && !isInjectedMessage(message) && message.text.trim())
  if (users.length === 0) return []
  const lines = ['## Index', '', '_User messages in order — first line, truncated._', '']
  const shown = users.slice(0, INDEX_MAX_ENTRIES)
  shown.forEach((message, index) => {
    const firstLine = message.text.split(/\r?\n/)[0] ?? ''
    const stamp = message.timestamp ? ' — ' + message.timestamp : ''
    lines.push(`${index + 1}. ${flattenLine(firstLine, INDEX_ENTRY_MAX_CHARS)}${stamp}`)
  })
  if (users.length > shown.length) lines.push('…')
  lines.push('')
  return lines
}

function buildOpeningLines(opening: string, openingIsExact: boolean): string[] {
  const lines: string[] = []
  lines.push('## Original request (first user message)')
  if (!openingIsExact) lines.push('_Taken from the session preview — the source file was not readable, so this may not be the very first message._')
  lines.push('')
  lines.push(clipOpening(opening))
  lines.push('')
  return lines
}

/** Source-session context builder: digest from the cached view (never raw file dumps). */
function buildFocusedPackage(view: HandoffPackageView, note?: string, openingMessage?: string | null, notice?: string): string {
  const preview = view.previewMessages ?? []
  const messages: PackageMessage[] = preview.map((message) => ({ role: message.role, text: message.text }))
  // 原始诉求优先：真读到的首条 > 预览里最早的一条 user 消息（可能不完整，须写明）；注入事件不算诉求。
  const fallbackOpening = messages.find((message) => message.role === 'user' && !isSystemInjectedText(message.text))?.text?.trim() ?? ''
  const opening = openingMessage?.trim() || fallbackOpening
  const openingIsExact = Boolean(openingMessage?.trim())
  const brief = resolveBrief(note, messages)
  // 摘要来自正文时摘掉原块，避免包顶与摘要/正文各出现一次。
  const bodyPreview = brief.hoisted ? preview.map((message) => ({ ...message, text: stripHandoffBrief(message.text) })).filter((message) => message.text.trim()) : preview
  const bodyMessages: PackageMessage[] = bodyPreview.map((message) => ({ role: message.role, text: message.text }))
  const lines: string[] = []
  lines.push('# Handoff context (focused)')
  lines.push('')
  lines.push(...buildMetaLines(view))
  lines.push('')
  if (notice) lines.push(notice, '')
  lines.push(...brief.lines)
  lines.push(...buildWhereStoppedLines(bodyMessages))
  if (opening) lines.push(...buildOpeningLines(opening, openingIsExact))
  lines.push('## Recent conversation digest')
  const digest = buildDigestLines(bodyPreview, openingIsExact ? opening : null)
  lines.push(...digest.lines)
  if (digest.dropped > 0) lines.push(`- … ${digest.dropped} earlier preview messages omitted to keep the package focused`)
  const body = lines.join('\n')
  return body.length > PACKAGE_MAX_CHARS ? body.slice(0, PACKAGE_MAX_CHARS) + '\n… (truncated)' : body
}

/** 全文形态：整套会话按时间顺序写进包；注入事件在读取层已跳过，超预算时最早的消息被丢弃并打上 truncated。 */
function buildFullPackage(view: HandoffPackageView, note: string | undefined, openingMessage: string | null | undefined, transcript: PackageMessage[], truncated: boolean, omittedEvents: number): string {
  // 读取层应已去噪；这里再过滤一遍并合并计数，保证包内绝不出现通知正文。
  const substantive = transcript.filter((message) => !isInjectedMessage(message))
  const omitted = omittedEvents + (transcript.length - substantive.length)
  const preview = view.previewMessages ?? []
  const fallbackOpening = preview.find((message) => message.role === 'user' && !isSystemInjectedText(message.text))?.text?.trim() ?? ''
  const opening = openingMessage?.trim() || fallbackOpening
  const openingIsExact = Boolean(openingMessage?.trim())
  const brief = resolveBrief(note, substantive)
  const bodyMessages = brief.hoisted ? substantive.map((message) => ({ ...message, text: stripHandoffBrief(message.text) })).filter((message) => message.text.trim()) : substantive
  const lines: string[] = []
  lines.push('# Handoff context (full transcript)')
  lines.push('')
  lines.push(...buildMetaLines(view))
  lines.push('')
  lines.push(...brief.lines)
  lines.push(...buildWhereStoppedLines(bodyMessages))
  if (opening) lines.push(...buildOpeningLines(opening, openingIsExact))
  lines.push(...buildIndexLines(bodyMessages))
  lines.push('## Full transcript')
  lines.push('')
  for (const message of bodyMessages) {
    const stamp = message.timestamp ? ' · ' + message.timestamp : ''
    lines.push(`### ${message.role}${stamp}`)
    lines.push('')
    lines.push(message.text)
    lines.push('')
  }
  if (omitted > 0) lines.push(`_${omitted} 条系统通知/命令回显已省略_`)
  if (truncated) lines.push('_Earlier messages omitted to keep the package within the size limit._')
  return lines.join('\n')
}

/** 首条消息独立预算，且过长时保头尾——中间过程可以省，原始诉求不行。 */
function clipOpening(text: string): string {
  if (text.length <= OPENING_MAX_CHARS) return text
  const tailChars = 1200
  return `${text.slice(0, OPENING_MAX_CHARS - tailChars)}\n… (原始诉求过长，中间省略) …\n${text.slice(-tailChars)}`
}

/** 摘要预算从最早的预览开始丢：接着干活要看的是收尾状态，不是开场。 */
function buildDigestLines(preview: { role: string; text: string }[], skipText: string | null): { lines: string[]; dropped: number } {
  const kept: string[] = []
  let used = 0
  let dropped = 0
  for (let index = preview.length - 1; index >= 0; index -= 1) {
    const message = preview[index]
    if (skipText && message.text.trim() === skipText) break
    const text = message.text.length > 400 ? message.text.slice(0, 400) + '…' : message.text
    const line = '- [' + message.role + '] ' + text.replace(/\n/g, ' ')
    if (used + line.length > FOCUSED_MAX_BYTES) {
      dropped = index + 1
      break
    }
    kept.unshift(line)
    used += line.length
  }
  return { lines: kept, dropped }
}

export function createAgentHistoryHandoffService(deps: AgentHistoryHandoffDeps) {
  const db = openHandoffDb(join(deps.getStorageDir(), 'agent-history', 'handoff', 'handoff.db'))

  return {
    list(): AgentHistoryHandoffRecord[] {
      return db.list()
    },

    async create(args: AgentHistoryHandoffCreateArgs): Promise<{ ok: true; record: AgentHistoryHandoffRecord } | { ok: false; reason: 'SESSION_NOT_FOUND' | 'PACKAGE_FAILED' | 'TARGET_UNREACHABLE' }> {
      const row = deps.cache?.listByProject(args.sourceProjectId).find((item) => item.sessionKey === args.sourceSessionKey)
      if (!row) return { ok: false, reason: 'SESSION_NOT_FOUND' }
      const view = JSON.parse(row.dataJson) as HandoffPackageView

      // Full mode: the source file must be reachable by the TARGET environment.
      let fullReachable = true
      if (args.mode === 'full') {
        fullReachable = deps.canTargetRead(args.targetProjectId, row.filePath)
        if (!fullReachable) {
          // v2 ⑧: inline the content instead of leaving a dead path reference.
          // (Focused-style digest is the inline fallback for stage 7 v1.)
        }
      }

      const intendedMechanism: AgentHistoryHandoffMechanism = args.mode === 'full' && fullReachable ? 'startup-file' : 'prompt-injection'
      const packageDir = join(deps.getStorageDir(), 'agent-history', 'handoff')
      const sourceAgent = (view.agent ?? row.providerId) as AgentHistoryAgent
      // 原始诉求必须进包：预览窗口只留最后 20 条，长会话的首条消息早就不在里面了。
      const openingMessage = await deps.readOpeningUserMessage?.({ projectId: args.sourceProjectId, sessionKey: args.sourceSessionKey, agent: sourceAgent })
      // 「完整版」复制：包内放整套会话正文；读不到全文时退回摘要并在包里写明，不悄悄降级。
      let body: string
      if (args.transcript === 'full') {
        const transcript = await deps.readFullTranscript?.({ projectId: args.sourceProjectId, sessionKey: args.sourceSessionKey, agent: sourceAgent, maxChars: FULL_TRANSCRIPT_MAX_CHARS, skipInjected: true })
        body = transcript ? buildFullPackage(view, args.note, openingMessage, transcript.messages, transcript.truncated, transcript.omittedEvents ?? 0) : buildFocusedPackage(view, args.note, openingMessage, '> Full transcript could not be read for this provider — fell back to the recent digest.')
      } else {
        body = buildFocusedPackage(view, args.note, openingMessage)
      }
      const bodyWithTranscript = args.mode === 'full' && fullReachable ? body + '\n\n## Full transcript\n' + row.filePath + '\n' : body

      // Idempotency (review fix): the record id is a hash over
      // (source, target, mode, package content). Re-clicking with unchanged
      // content resolves to the SAME id → return the existing record without
      // rewriting the file or re-launching the target. Changed content → new id.
      const contentHash = createHash('sha256')
        .update([args.sourceProjectId, args.sourceSessionKey, args.targetAgent, args.targetProjectId, args.mode, args.autoApprove ? 'auto-approve' : 'ask', body].join('\n'))
        .digest('hex')
        .slice(0, 16)
      const id = 'hnd-' + contentHash
      const existing = db.get(id)
      if (existing && existing.status !== 'failed') {
        return { ok: true, record: existing }
      }

      const packagePath = join(packageDir, id + '.md')
      try {
        mkdirSync(packageDir, { recursive: true })
        writeFileSync(packagePath, bodyWithTranscript)
      } catch {
        return { ok: false, reason: 'PACKAGE_FAILED' }
      }

      // Delivery: prompt-injection starts the target CLI with an initial
      // prompt referencing the package (Windows targets only in v1 — WSL
      // targets would need /mnt/<drive> path translation). Launch failure or
      // a WSL target degrades to manual: package exists, awaiting user load.
      // 提示词无论是否拉起成功都进记录：桌面端目标收不到终端指令，用户复制这段自行粘贴。
      const loadPrompt = buildAgentHandoffLoadPrompt({ id, packagePath })
      let status: AgentHistoryHandoffStatus = 'delivered'
      let effectiveMechanism: AgentHistoryHandoffMechanism = intendedMechanism
      // 目标只有桌面端（无命令行入口）时不必试拉：包已落盘，直接按手动加载记账。
      const autoLaunchable = deps.canAutoLaunch?.(args.targetAgent) !== false
      if (args.manual) {
        // 会话页「复制转交内容」：打包落记录即可，不碰运行时，粘贴文本由渲染层从 loadPrompt 取。
        effectiveMechanism = 'manual'
        status = 'pending'
      } else if (deps.startTargetRuntime && autoLaunchable) {
        try {
          const launched = await deps.startTargetRuntime({ projectId: args.targetProjectId, agent: args.targetAgent, initialPrompt: loadPrompt, autoApprove: Boolean(args.autoApprove) })
          if (!launched) {
            effectiveMechanism = 'manual'
            status = 'pending'
          }
        } catch {
          effectiveMechanism = 'manual'
          status = 'pending'
        }
      } else {
        effectiveMechanism = 'manual'
        status = 'pending'
      }
      const record: AgentHistoryHandoffRecord = {
        id,
        createdAt: new Date().toISOString(),
        sourceProjectId: args.sourceProjectId,
        sourceSessionKey: args.sourceSessionKey,
        sourceAgent: view.agent ?? row.providerId,
        sourceTitle: view.title ?? null,
        targetAgent: args.targetAgent,
        targetProjectId: args.targetProjectId,
        mode: args.mode,
        mechanism: effectiveMechanism,
        status,
        packagePath,
        autoApprove: Boolean(args.autoApprove),
        loadPrompt,
        ...(args.note?.trim() ? { note: args.note.trim() } : {}),
      }
      db.create(record)
      return { ok: true, record }
    },

    /**
     * 按记录 id 读回上下文包：路径只从记录里取，调用方给不了任意路径。
     * 包文件可能被清理（userData 不在版本库里），所以 FILE_NOT_FOUND 是正常状态而非异常。
     */
    async readPackage(id: string): Promise<AgentHistoryHandoffPackageResult> {
      if (!AGENT_DISPATCH_ID_PATTERN.test(id)) return { ok: false, reason: 'INVALID_ID' }
      const record = db.get(id)
      if (!record) return { ok: false, reason: 'RECORD_NOT_FOUND' }
      if (!record.packagePath) return { ok: false, reason: 'FILE_NOT_FOUND' }
      try {
        const info = await stat(record.packagePath)
        if (info.size > PACKAGE_READ_MAX_BYTES) return { ok: false, reason: 'READ_FAILED' }
        return { ok: true, path: record.packagePath, content: await readFile(record.packagePath, 'utf8') }
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return { ok: false, reason: 'FILE_NOT_FOUND' }
        return { ok: false, reason: 'READ_FAILED' }
      }
    },

    /** Explicit user confirmation (manual mechanism) or hook-verified load. */
    confirm(id: string, loaded: boolean): AgentHistoryHandoffRecord | null {
      const record = db.list().find((item) => item.id === id)
      if (!record) return null
      const next: AgentHistoryHandoffStatus = loaded ? 'confirmed' : record.status === 'delivered' ? 'pending' : record.status
      db.updateStatus(id, next)
      return { ...record, status: next }
    },

    markFailed(id: string): void {
      db.updateStatus(id, 'failed')
    },
  }
}
