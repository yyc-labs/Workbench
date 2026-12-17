import * as fs from 'fs'
import * as path from 'path'
import type { CliAgentKind, CliTranscriptMessage, CliTranscriptSession } from '../../../shared/cliTranscript'
import { inferSessionIdFromFileName, parseCliTranscriptLine } from './cliTranscriptParser'

/**
 * CodeBuddy 等 Agent 把子代理的会话写在 subagents/agent-xxx 目录下。
 * 这些不是用户主动开的 CLI 会话：既没有独立标题，sessionId 也会串到主会话的展示里，
 * 因此扫描、游标加载、登记三处统一跳过，避免它们出现在手机会话列表。
 */
export function isSubagentTranscriptPath(filePath: string): boolean {
  return /(^|\/)subagents\//i.test(filePath.replace(/\\/g, '/'))
}

/** 单个文件的增量游标。 */
interface FileCursor {
  path: string
  agentKind: CliAgentKind
  sessionId: string
  /** 已消费到的字节偏移。 */
  offset: number
  /** 上次读到的半行残留（无换行符结尾）。 */
  pending: string
  /** 该文件的会话级 cwd（Codex 由 session_meta 提供）。 */
  sessionCwd?: string
  mtimeMs: number
}

/** 游标持久化结构。 */
type CursorFile = Record<string, Omit<FileCursor, 'path'>>

/**
 * 从 offset 处切出完整行；无换行符结尾的残段留到下次（半行保护）。
 * 返回新 offset 与本次可读完整行。
 */
export function sliceCompleteLines(buffer: string, pending: string): { lines: string[]; pending: string } {
  const combined = pending + buffer
  const lines: string[] = []
  let consumed = 0
  for (let i = 0; i < combined.length; i++) {
    if (combined[i] === '\n') {
      const line = combined.slice(consumed, i)
      // strip \r for CRLF
      lines.push(line.endsWith('\r') ? line.slice(0, -1) : line)
      consumed = i + 1
    }
  }
  return { lines, pending: combined.slice(consumed) }
}

export class CliTranscriptStore {
  private readonly cursors = new Map<string, FileCursor>()
  private readonly sessions = new Map<string, CliTranscriptSession>()
  /** Hook 归属：projectId → 当前 sessionId 集合。 */
  private readonly currentByProject = new Map<string, Set<string>>()
  private readonly cursorPath: string

  constructor(cursorPath: string) {
    this.cursorPath = cursorPath
    this.loadCursors()
  }

  // ── 游标持久化 ────────────────────────────────────────────
  private loadCursors(): void {
    try {
      if (!fs.existsSync(this.cursorPath)) return
      const data = JSON.parse(fs.readFileSync(this.cursorPath, 'utf8')) as CursorFile
      for (const [filePath, cursor] of Object.entries(data)) {
        // 存量游标里的子代理文件直接丢弃：留着它们会在 scanAll 时重建出假会话。
        // 下次 saveCursors 会把这些键从磁盘上一并清掉。
        if (isSubagentTranscriptPath(filePath)) continue
        // 冷启动全量重扫：sessions 只存在于内存，进程重启后为空。
        // 若沿用磁盘上的末尾偏移，consumeFile 会因 size === offset 直接跳过旧文件，
        // 历史会话永远建不出来。这里归零偏移，让首次 scanAll 重建索引。
        this.cursors.set(filePath, {
          path: filePath,
          ...cursor,
          offset: 0,
          pending: '',
          sessionCwd: undefined,
          mtimeMs: 0,
        })
      }
    } catch {
      // 游标损坏则忽略，重新建立。
    }
  }

  saveCursors(): void {
    try {
      const data: CursorFile = {}
      for (const [filePath, cursor] of this.cursors) {
        const { path: _path, ...rest } = cursor
        data[filePath] = rest
      }
      fs.mkdirSync(path.dirname(this.cursorPath), { recursive: true })
      fs.writeFileSync(this.cursorPath, JSON.stringify(data), 'utf8')
    } catch {
      // 落盘失败不影响运行。
    }
  }

  /** 注册/发现一个文件；返回是否新登记。 */
  registerFile(agentKind: CliAgentKind, filePath: string): boolean {
    if (isSubagentTranscriptPath(filePath)) return false
    if (this.cursors.has(filePath)) return false
    let sessionId = ''
    try {
      sessionId = inferSessionIdFromFileName(agentKind, path.basename(filePath))
    } catch {
      sessionId = path.basename(filePath, '.jsonl')
    }
    this.cursors.set(filePath, {
      path: filePath,
      agentKind,
      sessionId,
      offset: 0,
      pending: '',
      mtimeMs: 0,
    })
    return true
  }

  /**
   * 增量读取一个文件：只读 offset 之后的新字节，半行保护，解析并更新会话索引。
   * 正文不常驻内存，按需由 getSessionHistory 从磁盘分页读取。
   * onMessages 回吐本次真正新增的消息，供远程网关按会话扇出；轮转重读属历史重建，不回吐。
   */
  consumeFile(filePath: string, onMessages?: (sessionId: string, messages: CliTranscriptMessage[]) => void): number {
    const cursor = this.cursors.get(filePath)
    if (!cursor) return 0
    let stat: fs.Stats
    try {
      stat = fs.statSync(filePath)
    } catch {
      // 文件消失（如 30 天清理）→ 移除游标，保留已读会话索引。
      this.cursors.delete(filePath)
      return 0
    }
    // 截断或轮转：文件变小（size < offset）→ 归零重读。
    // 不用 mtime 判断（毫秒精度下连续重写可能相同，导致 flaky）；等长重写属已知边界。
    let rewound = false
    if (stat.size < cursor.offset) {
      rewound = true
      cursor.offset = 0
      cursor.pending = ''
      cursor.sessionCwd = undefined
      // 文件被重写，旧索引作废，避免新旧消息混杂。
      const session = this.sessions.get(cursor.sessionId)
      if (session) {
        session.firstAt = 0
        session.lastActivityAt = 0
        session.messageCount = 0
      }
    }
    if (stat.size === cursor.offset) return 0

    let buffer: string
    try {
      const fd = fs.openSync(filePath, 'r')
      try {
        const length = stat.size - cursor.offset
        const buf = Buffer.alloc(length)
        fs.readSync(fd, buf, 0, length, cursor.offset)
        buffer = buf.toString('utf8')
      } finally {
        fs.closeSync(fd)
      }
    } catch {
      return 0
    }

    // 整段新字节都已读入（半行残段留在 pending 等下次追加），所以游标前进到文件末尾。
    // 若回退到半行起点会重复读同一段，拼出错误 JSON。
    const { lines, pending } = sliceCompleteLines(buffer, cursor.pending)
    cursor.pending = pending
    cursor.offset = stat.size
    cursor.mtimeMs = stat.mtimeMs

    const collectAdded = Boolean(onMessages) && !rewound
    const added: CliTranscriptMessage[] = []
    for (let i = 0; i < lines.length; i++) {
      // 解析时的序号沿用会话已解析消息总数，避免 fallback id 重复。
      const parsedIndex = this.sessions.get(cursor.sessionId)?.messageCount ?? 0
      const parsed = parseCliTranscriptLine(cursor.agentKind, lines[i], parsedIndex, cursor.sessionCwd)
      if (!parsed) continue
      if (parsed.kind === 'title') {
        // 文件内容里的真实 sessionId 优先于文件名推断值（计划要求）。
        if (parsed.sessionId) this.rekeySession(cursor, parsed.sessionId)
        if (parsed.titleIsCwd) {
          // Codex session_meta：cwd 当作会话级 cwd，后续响应行回填。
          cursor.sessionCwd = parsed.title
          this.ensureSession(cursor, parsed.title)
        } else {
          // ai-title / custom-title 是真标题，不能当 cwd 用。
          this.ensureSession(cursor)
          const session = this.sessions.get(cursor.sessionId)
          if (session && parsed.title && !session.title) session.title = parsed.title
        }
        continue
      }
      const msg = parsed.message
      if (msg.sessionId) this.rekeySession(cursor, msg.sessionId)
      this.recordMessage(cursor, msg)
      if (collectAdded) added.push(msg)
    }
    const session = this.sessions.get(cursor.sessionId)
    if (session) session.isCurrent = this.isCurrent(cursor.sessionId)
    // 只推本次新落盘的增量；rekey 后一律用最终 sessionId，避免订阅方按旧 id 找不到会话。
    if (onMessages && added.length > 0) onMessages(cursor.sessionId, added)
    return lines.length
  }

  /** 把会话索引从文件名推断 id 迁移到内容里的真实 id（Hook 的 sessionId 即此值）。 */
  private rekeySession(cursor: FileCursor, newId: string): void {
    const oldId = cursor.sessionId
    if (oldId === newId) return
    const session = this.sessions.get(oldId)
    if (session) {
      this.sessions.delete(oldId)
      session.sessionId = newId
      this.sessions.set(newId, session)
      const currentProject = this.currentProjectFor(newId)
      if (currentProject) {
        session.projectId = currentProject
        session.isCurrent = true
      }
    }
    cursor.sessionId = newId
  }

  private currentProjectFor(sessionId: string): string | undefined {
    for (const [projectId, set] of this.currentByProject) {
      if (set.has(sessionId)) return projectId
    }
    return undefined
  }

  private ensureSession(cursor: FileCursor, cwd?: string): void {
    let session = this.sessions.get(cursor.sessionId)
    if (!session) {
      session = {
        sessionId: cursor.sessionId,
        agentKind: cursor.agentKind,
        projectId: undefined,
        cwd,
        title: '',
        firstAt: 0,
        lastActivityAt: 0,
        messageCount: 0,
      }
      const currentProject = this.currentProjectFor(cursor.sessionId)
      if (currentProject) {
        session.projectId = currentProject
        session.isCurrent = true
      }
      this.sessions.set(cursor.sessionId, session)
    }
    if (cwd && !session.cwd) session.cwd = cwd
  }

  private updateSessionMeta(session: CliTranscriptSession, msg: CliTranscriptMessage): void {
    session.messageCount += 1
    if (session.firstAt === 0 || msg.at < session.firstAt) session.firstAt = msg.at
    if (msg.at > session.lastActivityAt) session.lastActivityAt = msg.at
    if (!session.title && (msg.role === 'user' || msg.role === 'assistant') && msg.content) {
      session.title = msg.content.replace(/\s+/g, ' ').slice(0, 80)
    }
  }

  /** 只更新会话级统计；正文按需从磁盘读取，不在内存保留。 */
  private recordMessage(cursor: FileCursor, msg: CliTranscriptMessage): void {
    this.ensureSession(cursor, msg.cwd ?? cursor.sessionCwd)
    const session = this.sessions.get(cursor.sessionId)
    if (session) this.updateSessionMeta(session, msg)
  }

  // ── Hook 归属 ─────────────────────────────────────────────
  markCurrent(projectId: string, sessionId: string): void {
    const set = this.currentByProject.get(projectId) ?? new Set()
    set.add(sessionId)
    this.currentByProject.set(projectId, set)
    const session = this.sessions.get(sessionId)
    if (session) {
      session.isCurrent = true
      session.projectId = projectId
    }
  }

  endCurrent(projectId: string, sessionId: string): void {
    const set = this.currentByProject.get(projectId)
    if (!set) return
    set.delete(sessionId)
    const session = this.sessions.get(sessionId)
    if (session) session.isCurrent = this.isCurrent(sessionId)
  }

  private isCurrent(sessionId: string): boolean {
    for (const set of this.currentByProject.values()) {
      if (set.has(sessionId)) return true
    }
    return false
  }

  /** 给 cwd 映射到 projectId（由外部注入映射函数，避免 main 依赖 shared 之外）。 */
  attachProjectId(sessionId: string, projectId: string): void {
    const session = this.sessions.get(sessionId)
    if (session) session.projectId = projectId
  }

  // ── 查询接口 ──────────────────────────────────────────────
  listSessions(projectId?: string): CliTranscriptSession[] {
    let list = [...this.sessions.values()]
    if (projectId) list = list.filter((s) => s.projectId === projectId)
    return list.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  /**
   * 按需分页：进入会话/翻页时才从源文件解析出正文，内存不常驻历史。
   * before 为上一页最早一条的时间戳，limit 上限 500。
   */
  getSessionHistory(sessionId: string, before?: number, limit = 100): CliTranscriptMessage[] {
    const cursor = this.findCursorBySessionId(sessionId)
    if (!cursor) return []
    let content: string
    try {
      content = fs.readFileSync(cursor.path, 'utf8')
    } catch {
      return []
    }
    const { lines } = sliceCompleteLines(content, '')
    const all: CliTranscriptMessage[] = []
    let localSessionId = cursor.sessionId
    let sessionCwd = cursor.sessionCwd
    let messageIndex = 0
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseCliTranscriptLine(cursor.agentKind, lines[i], messageIndex, sessionCwd)
      if (!parsed) continue
      if (parsed.kind === 'title') {
        if (parsed.sessionId) localSessionId = parsed.sessionId
        if (parsed.titleIsCwd) sessionCwd = parsed.title
        continue
      }
      const msg = parsed.message
      if (msg.sessionId) localSessionId = msg.sessionId
      messageIndex += 1
      if (localSessionId !== sessionId) continue
      all.push(msg)
    }
    const filtered = before !== undefined ? all.filter((m) => m.at < before) : all
    return filtered.slice(-Math.min(limit, 500))
  }

  getSession(sessionId: string): CliTranscriptSession | undefined {
    return this.sessions.get(sessionId)
  }

  private findCursorBySessionId(sessionId: string): FileCursor | null {
    for (const cursor of this.cursors.values()) {
      if (cursor.sessionId === sessionId) return cursor
    }
    return null
  }

  /** 按会话 id 反查源文件：远程订阅靠它确认会话存在并把增量绑定到正确的文件游标。 */
  findFileBySessionId(sessionId: string): string | null {
    return this.findCursorBySessionId(sessionId)?.path ?? null
  }

  /** 订阅回执用的当前消息数；手机据此判断首屏拉取是否落后于实时事件。 */
  getSessionMessageCount(sessionId: string): number {
    return this.sessions.get(sessionId)?.messageCount ?? 0
  }
}
