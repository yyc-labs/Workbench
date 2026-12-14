import * as fs from 'fs'
import * as path from 'path'
import type { CliAgentKind, CliTranscriptMessage, CliTranscriptSession } from '../../../shared/cliTranscript'
import { inferSessionIdFromFileName, parseCliTranscriptLine } from './cliTranscriptParser'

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
  private readonly messages = new Map<string, CliTranscriptMessage[]>()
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
        // 冷启动全量重扫：sessions/messages 只存在于内存，进程重启后为空。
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
    if (!this.messages.has(sessionId)) this.messages.set(sessionId, [])
    return true
  }

  /** 增量读取一个文件：只读 offset 之后的新字节，半行保护，解析并入索引。 */
  consumeFile(filePath: string): number {
    const cursor = this.cursors.get(filePath)
    if (!cursor) return 0
    let stat: fs.Stats
    try {
      stat = fs.statSync(filePath)
    } catch {
      // 文件消失（如 30 天清理）→ 移除游标，保留已读消息索引。
      this.cursors.delete(filePath)
      return 0
    }
    // 截断或轮转：文件变小（size < offset）→ 归零重读。
    // 不用 mtime 判断（毫秒精度下连续重写可能相同，导致 flaky）；等长重写属已知边界。
    if (stat.size < cursor.offset) {
      cursor.offset = 0
      cursor.pending = ''
      cursor.sessionCwd = undefined
      // 文件被重写，旧索引作废，避免新旧消息混杂。
      this.messages.set(cursor.sessionId, [])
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

    for (let i = 0; i < lines.length; i++) {
      const listBefore = this.messages.get(cursor.sessionId) ?? []
      const parsed = parseCliTranscriptLine(cursor.agentKind, lines[i], listBefore.length, cursor.sessionCwd)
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
      const list = this.messages.get(cursor.sessionId) ?? []
      list.push(msg)
      this.messages.set(cursor.sessionId, list)
      this.ensureSession(cursor, msg.cwd ?? cursor.sessionCwd)
    }
    const finalList = this.messages.get(cursor.sessionId) ?? []
    this.updateSession(cursor, finalList)
    return lines.length
  }

  /** 把会话索引从文件名推断 id 迁移到内容里的真实 id（Hook 的 sessionId 即此值）。 */
  private rekeySession(cursor: FileCursor, newId: string): void {
    const oldId = cursor.sessionId
    if (oldId === newId) return
    const msgs = this.messages.get(oldId)
    if (msgs) {
      this.messages.delete(oldId)
      this.messages.set(newId, msgs)
    }
    const session = this.sessions.get(oldId)
    if (session) {
      this.sessions.delete(oldId)
      session.sessionId = newId
      this.sessions.set(newId, session)
    }
    cursor.sessionId = newId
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
      this.sessions.set(cursor.sessionId, session)
    }
    if (cwd && !session.cwd) session.cwd = cwd
  }

  private updateSession(cursor: FileCursor, list: CliTranscriptMessage[]): void {
    const session = this.sessions.get(cursor.sessionId)
    if (!session) return
    session.messageCount = list.length
    for (const msg of list) {
      if (session.firstAt === 0 || msg.at < session.firstAt) session.firstAt = msg.at
      if (msg.at > session.lastActivityAt) session.lastActivityAt = msg.at
      if (!session.title && (msg.role === 'user' || msg.role === 'assistant') && msg.content) {
        session.title = msg.content.replace(/\s+/g, ' ').slice(0, 80)
      }
    }
    session.isCurrent = this.isCurrent(cursor.sessionId)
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

  getSessionHistory(sessionId: string, before?: number, limit = 100): CliTranscriptMessage[] {
    const list = this.messages.get(sessionId) ?? []
    const filtered = before !== undefined ? list.filter((m) => m.at < before) : list
    return filtered.slice(-Math.min(limit, 500))
  }

  getSession(sessionId: string): CliTranscriptSession | undefined {
    return this.sessions.get(sessionId)
  }
}
