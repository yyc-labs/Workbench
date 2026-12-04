import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentChatMessage, LocalAgentJournalEntry, LocalAgentMessage, LocalAgentRunChange, LocalAgentRunDetail, LocalAgentRunSummary, LocalAgentSubagentTranscript } from '../../../shared/localAgent/types'
import { LruCache } from '../../../shared/lruCache'
import type { LocalAgentDiagnosticEntry, LocalAgentDiagnosticRecord } from './diagnostics'
import { type LocalAgentLockedPrompt, type LocalAgentPromptSnapshot, lockPromptSnapshot, normalizePromptSnapshot } from './prompt-snapshot'
import type { LocalAgentWorkerStartRequest } from './protocol'

export type StoredRunRecord = {
  summary: LocalAgentRunSummary
  changes: LocalAgentRunChange[]
}

/** 排队项的完整启动快照：磁盘是队列的唯一事实来源，重启后据此恢复。 */
export type StoredQueuedRequest = {
  request: LocalAgentWorkerStartRequest
  position: number
  createdAt: number
}

/**
 * 一个会话（thread）= 一套追加日志：
 *
 *   threads/<projectId>/<threadId>/
 *     runs.jsonl       每轮 summary 的 upsert 记录（只追加，读时取每个 runId 的最后一条）
 *     changes.jsonl    每轮文件改动记录（只追加，按 runId 分组）
 *     messages.jsonl   消息 upsert 记录（只追加，按 message.id 合并）
 *     events.jsonl     审计日志（只追加，按 runId 过滤 + seq 去重）
 *     diagnostics.jsonl 失败/异常收录（只追加，按 runId 过滤；完整工具参数）
 *     contexts/<runId>.json       该轮真正送出的上下文快照
 *     backups/<runId>-<seq>.json  撤销用文件备份
 *     queue/<runId>.json          排队启动快照
 *     prompt.json                 按能力组冻结的 system prompt 变体 + AGENTS.md 初始快照
 *     attachments/                会话级图片附件
 */
/** 常驻缓存上限：只保留最近活跃的 run，长会话项目不会单调增长。 */
const MAX_CACHED_RUN_KEYS = 512
/** 单个 run 的消息指纹上限：超长 run 下按最近写入淘汰，指纹只是「跳过相同行」的加速，丢了只会多写一次。 */
const MAX_FINGERPRINTS_PER_RUN = 4000

const seqCache = new LruCache<string, number>(MAX_CACHED_RUN_KEYS)
/** 每个 run 最近一次落盘的消息内容指纹（sha1）：追加日志只写变化的行，缓存本身不占大内存。 */
const messageWriteCache = new LruCache<string, LruCache<string, string>>(MAX_CACHED_RUN_KEYS)

const ATTACHMENT_EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024

type RunRecordLine = { runId: string; summary: LocalAgentRunSummary }
type ChangeRecordLine = { runId: string; change: LocalAgentRunChange }
type MessageRecordLine = { runId: string; message: LocalAgentMessage }
type JournalLine = LocalAgentJournalEntry & { runId: string }

function safePathSegment(value: string, fallback: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || fallback
}

function messageFingerprint(message: LocalAgentMessage): string {
  return createHash('sha1').update(JSON.stringify(message)).digest('hex')
}

function decodeImageAttachment(attachment: { id: string; mimeType: string; dataUrl: string }): { buffer: Buffer; extension: string } {
  const match = /^data:([^;,]+);base64,(.+)$/.exec(attachment.dataUrl)
  if (!match) throw new Error('Invalid image data URL.')
  const extension = ATTACHMENT_EXTENSION[attachment.mimeType]
  if (!extension) throw new Error('Unsupported image type. Use PNG, JPEG or WebP.')
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.byteLength > MAX_ATTACHMENT_BYTES) throw new Error('Image attachment is too large.')
  return { buffer, extension }
}

/** 同一文件的写入串行化：并行工具调用会并发落盘，Windows 上 rm+rename 回退不是原子的。 */
const writeQueues = new Map<string, Promise<unknown>>()

function runKey(projectId: string, runId: string): string {
  return `${projectId}\u0000${runId}`
}

function queueWrite<T>(filePath: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(filePath) ?? Promise.resolve()
  const next = previous.then(task, task)
  writeQueues.set(filePath, next)
  const cleanup = () => {
    if (writeQueues.get(filePath) === next) writeQueues.delete(filePath)
  }
  void next.then(cleanup, cleanup)
  return next
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await queueWrite(filePath, async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    // 唯一临时名：并发写同一毫秒也不会撞名。
    const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`
    await fs.writeFile(temporary, JSON.stringify(value, null, 2), 'utf8')
    try {
      await fs.rename(temporary, filePath)
    } catch (error) {
      if (process.platform !== 'win32') {
        await fs.rm(temporary, { force: true }).catch(() => undefined)
        throw error
      }
      // Windows does not always replace an existing file with rename().
      await fs.rm(filePath, { force: true })
      try {
        await fs.rename(temporary, filePath)
      } catch (retryError) {
        await fs.rm(temporary, { force: true }).catch(() => undefined)
        throw retryError
      }
    }
  })
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** JSONL 追加：一次写入多行，单次 append 减少跨进程交错窗口；损坏/半行读取时跳过。 */
async function appendJsonLines(filePath: string, lines: string[]): Promise<void> {
  if (lines.length === 0) return
  await queueWrite(filePath, async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.appendFile(filePath, `${lines.join('\n')}\n`, 'utf8')
  })
}

async function readJsonLines<T>(filePath: string): Promise<T[]> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    if (!raw) return []
    const out: T[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as T)
      } catch {
        // 半行/损坏行：跳过，不影响后续记录。
      }
    }
    return out
  } catch {
    return []
  }
}

/** 迁移时改写旧绝对附件路径：只做完整字符串匹配，不碰文件正文。 */
export function rewriteStoredPaths<T>(value: T, replacements: Map<string, string>): T {
  if (typeof value === 'string') return (replacements.get(value) ?? value) as T
  if (Array.isArray(value)) return value.map((item) => rewriteStoredPaths(item, replacements)) as T
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = rewriteStoredPaths(item, replacements)
    return out as T
  }
  return value
}

/** 数据根由调用方给定（home 下）：仓库不再自己拼接目录名，存储位置只有一个决定点。 */
export function createLocalAgentRunRepository(getDataRootPath: () => string) {
  const rootDir = (): string => getDataRootPath()
  const threadsRoot = (): string => path.join(rootDir(), 'threads')
  const legacyRunsRoot = (): string => path.join(rootDir(), 'runs')
  const projectThreadsDir = (projectId: string): string => path.join(threadsRoot(), safePathSegment(projectId, 'project'))
  const threadDir = (projectId: string, threadId: string): string => path.join(projectThreadsDir(projectId), safePathSegment(threadId, 'thread'))
  const runsFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'runs.jsonl')
  const changesFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'changes.jsonl')
  const messagesFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'messages.jsonl')
  const journalFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'events.jsonl')
  const diagnosticsFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'diagnostics.jsonl')
  const contextPath = (projectId: string, threadId: string, runId: string): string => path.join(threadDir(projectId, threadId), 'contexts', `${safePathSegment(runId, 'run')}.json`)
  const backupPath = (projectId: string, threadId: string, runId: string, seq: number): string => path.join(threadDir(projectId, threadId), 'backups', `${safePathSegment(runId, 'run')}-${seq}.json`)
  const queuedRequestPath = (projectId: string, threadId: string, runId: string): string => path.join(threadDir(projectId, threadId), 'queue', `${safePathSegment(runId, 'run')}.json`)
  const promptSnapshotPath = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'prompt.json')
  const subagentTranscriptPath = (projectId: string, threadId: string, runId: string, callId: string): string => path.join(threadDir(projectId, threadId), 'subagents', `${safePathSegment(runId, 'run')}__${safePathSegment(callId, 'call')}.json`)

  /** runId → threadId 缓存：worker 启动时显式登记；主进程读取时按项目扫描一次即可命中（LRU 兜住长会话）。 */
  const threadByRun = new LruCache<string, string>(MAX_CACHED_RUN_KEYS)

  function rememberRunThread(projectId: string, runId: string, threadId: string): void {
    threadByRun.set(runKey(projectId, runId), threadId)
  }

  function threadIdOf(summary: LocalAgentRunSummary): string {
    return summary.threadId ?? summary.id
  }

  async function listThreadFolders(projectId: string): Promise<string[]> {
    return await fs
      .readdir(projectThreadsDir(projectId), { withFileTypes: true })
      .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
      .catch(() => [] as string[])
  }

  async function listProjectIds(): Promise<string[]> {
    return await fs
      .readdir(threadsRoot(), { withFileTypes: true })
      .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
      .catch(() => [] as string[])
  }

  async function readThreadSummaries(projectId: string, threadFolder: string): Promise<LocalAgentRunSummary[]> {
    const lines = await readJsonLines<RunRecordLine>(path.join(projectThreadsDir(projectId), threadFolder, 'runs.jsonl'))
    const byRun = new Map<string, LocalAgentRunSummary>()
    for (const line of lines) {
      const summary = line?.summary
      if (!summary?.id) continue
      byRun.set(summary.id, summary)
      rememberRunThread(projectId, summary.id, threadIdOf(summary))
    }
    return [...byRun.values()]
  }

  async function resolveThreadId(projectId: string, runId: string): Promise<string | null> {
    const cached = threadByRun.get(runKey(projectId, runId))
    if (cached) return cached
    for (const folder of await listThreadFolders(projectId)) {
      const summaries = await readThreadSummaries(projectId, folder)
      const hit = summaries.find((summary) => summary.id === runId)
      if (hit) return threadIdOf(hit)
    }
    return null
  }

  async function readThreadChanges(projectId: string, threadFolder: string): Promise<Map<string, LocalAgentRunChange[]>> {
    const lines = await readJsonLines<ChangeRecordLine>(path.join(projectThreadsDir(projectId), threadFolder, 'changes.jsonl'))
    const byRun = new Map<string, Map<number, LocalAgentRunChange>>()
    for (const line of lines) {
      if (!line?.runId || !line.change) continue
      const bySeq = byRun.get(line.runId) ?? new Map<number, LocalAgentRunChange>()
      bySeq.set(line.change.seq, line.change)
      byRun.set(line.runId, bySeq)
    }
    const out = new Map<string, LocalAgentRunChange[]>()
    for (const [runId, bySeq] of byRun)
      out.set(
        runId,
        [...bySeq.values()].sort((a, b) => a.seq - b.seq),
      )
    return out
  }

  async function readThreadMessages(projectId: string, threadFolder: string): Promise<Map<string, LocalAgentMessage[]>> {
    const lines = await readJsonLines<MessageRecordLine>(path.join(projectThreadsDir(projectId), threadFolder, 'messages.jsonl'))
    const byRunMessage = new Map<string, Map<string, LocalAgentMessage>>()
    for (const line of lines) {
      if (!line?.runId || !line.message?.id) continue
      const messages = byRunMessage.get(line.runId) ?? new Map<string, LocalAgentMessage>()
      // Map 保留首次出现的位置，值取最后一次 upsert。
      messages.set(line.message.id, line.message)
      byRunMessage.set(line.runId, messages)
    }
    const out = new Map<string, LocalAgentMessage[]>()
    for (const [runId, messages] of byRunMessage) out.set(runId, [...messages.values()])
    return out
  }

  async function readThreadJournal(projectId: string, threadFolder: string): Promise<Map<string, LocalAgentJournalEntry[]>> {
    const lines = await readJsonLines<JournalLine>(path.join(projectThreadsDir(projectId), threadFolder, 'events.jsonl'))
    const byRun = new Map<string, Map<number, LocalAgentJournalEntry>>()
    for (const line of lines) {
      if (!line?.runId || typeof line.seq !== 'number') continue
      const bySeq = byRun.get(line.runId) ?? new Map<number, LocalAgentJournalEntry>()
      const { runId: _runId, ...entry } = line
      bySeq.set(line.seq, entry)
      byRun.set(line.runId, bySeq)
    }
    const out = new Map<string, LocalAgentJournalEntry[]>()
    for (const [runId, bySeq] of byRun)
      out.set(
        runId,
        [...bySeq.values()].sort((a, b) => a.seq - b.seq),
      )
    return out
  }

  async function createRun(record: StoredRunRecord): Promise<void> {
    const { summary } = record
    const threadId = threadIdOf(summary)
    rememberRunThread(summary.projectId, summary.id, threadId)
    await appendJsonLines(runsFile(summary.projectId, threadId), [JSON.stringify({ runId: summary.id, summary } satisfies RunRecordLine)])
    seqCache.set(runKey(summary.projectId, summary.id), 0)
    messageWriteCache.delete(runKey(summary.projectId, summary.id))
  }

  /** changes 走 changes.jsonl（recordChange 时追加），这里只落 summary 的 upsert。 */
  async function saveRunRecord(summary: LocalAgentRunSummary, _changes: LocalAgentRunChange[]): Promise<void> {
    const threadId = threadIdOf(summary)
    rememberRunThread(summary.projectId, summary.id, threadId)
    await appendJsonLines(runsFile(summary.projectId, threadId), [JSON.stringify({ runId: summary.id, summary } satisfies RunRecordLine)])
  }

  async function appendRunChange(projectId: string, runId: string, change: LocalAgentRunChange): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    await appendJsonLines(changesFile(projectId, threadId), [JSON.stringify({ runId, change } satisfies ChangeRecordLine)])
  }

  async function readRunRecord(projectId: string, runId: string): Promise<StoredRunRecord | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    const folder = safePathSegment(threadId, 'thread')
    const summary = (await readThreadSummaries(projectId, folder)).find((item) => item.id === runId)
    if (!summary) return null
    const changes = (await readThreadChanges(projectId, folder)).get(runId) ?? []
    return { summary, changes }
  }

  async function saveMessages(projectId: string, runId: string, messages: LocalAgentMessage[]): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    const key = runKey(projectId, runId)
    let cache = messageWriteCache.get(key)
    if (!cache) {
      cache = new LruCache<string, string>(MAX_FINGERPRINTS_PER_RUN)
      for (const message of await readMessages(projectId, runId)) cache.set(message.id, messageFingerprint(message))
      messageWriteCache.set(key, cache)
    }
    const lines: string[] = []
    for (const message of messages) {
      const fingerprint = messageFingerprint(message)
      if (cache.get(message.id) === fingerprint) continue
      cache.set(message.id, fingerprint)
      lines.push(JSON.stringify({ runId, message } satisfies MessageRecordLine))
    }
    await appendJsonLines(messagesFile(projectId, threadId), lines)
  }

  async function readMessages(projectId: string, runId: string): Promise<LocalAgentMessage[]> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return []
    return (await readThreadMessages(projectId, safePathSegment(threadId, 'thread'))).get(runId) ?? []
  }

  async function saveContext(projectId: string, runId: string, messages: LocalAgentChatMessage[]): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    await writeJsonAtomic(contextPath(projectId, threadId, runId), messages)
  }

  async function readContext(projectId: string, runId: string): Promise<LocalAgentChatMessage[] | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    const messages = await readJson<LocalAgentChatMessage[]>(contextPath(projectId, threadId, runId))
    return Array.isArray(messages) ? messages : null
  }

  async function appendJournal(projectId: string, runId: string, type: string, data: Record<string, unknown> = {}, meta: { ts?: number; seq?: number } = {}): Promise<LocalAgentJournalEntry> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    const key = runKey(projectId, runId)
    let seq = seqCache.get(key)
    if (seq === undefined) {
      const lines = await readJsonLines<JournalLine>(journalFile(projectId, threadId))
      seq = lines.reduce((max, line) => (line.runId === runId && typeof line.seq === 'number' ? Math.max(max, line.seq) : max), 0)
    }
    const entry: LocalAgentJournalEntry = { seq: meta.seq ?? seq + 1, ts: meta.ts ?? Date.now(), type, ...data }
    seqCache.set(key, Math.max(seq, entry.seq))
    await appendJsonLines(journalFile(projectId, threadId), [JSON.stringify({ runId, ...entry } satisfies JournalLine)])
    return entry
  }

  async function readJournal(projectId: string, runId: string): Promise<LocalAgentJournalEntry[]> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return []
    return (await readThreadJournal(projectId, safePathSegment(threadId, 'thread'))).get(runId) ?? []
  }

  /** 失败/异常收录：线程级追加，不参与运行状态；找不到 run 时静默丢弃。 */
  async function appendDiagnostic(projectId: string, runId: string, entry: LocalAgentDiagnosticEntry): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return
    const record: LocalAgentDiagnosticRecord = { ...entry, at: Date.now(), runId, threadId, projectId }
    await appendJsonLines(diagnosticsFile(projectId, threadId), [JSON.stringify(record)])
  }

  async function readDiagnostics(projectId: string, runId: string): Promise<LocalAgentDiagnosticRecord[]> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return []
    const lines = await readJsonLines<LocalAgentDiagnosticRecord>(diagnosticsFile(projectId, threadId))
    return lines.filter((line) => line?.runId === runId)
  }

  async function readRun(projectId: string, runId: string): Promise<LocalAgentRunDetail | null> {
    const record = await readRunRecord(projectId, runId)
    if (!record) return null
    return {
      summary: record.summary,
      changes: record.changes,
      messages: await readMessages(projectId, runId),
      journal: await readJournal(projectId, runId),
    }
  }

  async function listRuns(projectId?: string): Promise<LocalAgentRunSummary[]> {
    const projectIds = projectId ? [projectId] : await listProjectIds()
    const byRun = new Map<string, LocalAgentRunSummary>()
    for (const id of projectIds) {
      for (const folder of await listThreadFolders(id)) {
        for (const summary of await readThreadSummaries(id, folder)) {
          if (!byRun.has(summary.id)) byRun.set(summary.id, summary)
        }
      }
    }
    return [...byRun.values()].sort((a, b) => b.startedAt - a.startedAt)
  }

  /** 单个会话的 run 摘要（不含消息/改动/日志）：会话级标题等只要摘要，不必扫全项目所有会话目录。 */
  async function listThreadRuns(projectId: string, threadId: string): Promise<LocalAgentRunSummary[]> {
    const folder = safePathSegment(threadId, 'thread')
    return (await readThreadSummaries(projectId, folder)).filter((summary) => threadIdOf(summary) === threadId).sort((a, b) => a.startedAt - b.startedAt)
  }

  async function getThread(projectId: string, threadId: string): Promise<LocalAgentRunDetail[]> {
    const folder = safePathSegment(threadId, 'thread')
    const summaries = (await readThreadSummaries(projectId, folder)).filter((summary) => threadIdOf(summary) === threadId).sort((a, b) => a.startedAt - b.startedAt)
    if (summaries.length === 0) return []
    const changes = await readThreadChanges(projectId, folder)
    const messages = await readThreadMessages(projectId, folder)
    const journal = await readThreadJournal(projectId, folder)
    return summaries.map((summary) => ({
      summary,
      changes: changes.get(summary.id) ?? [],
      messages: messages.get(summary.id) ?? [],
      journal: journal.get(summary.id) ?? [],
    }))
  }

  async function saveBackup(projectId: string, runId: string, seq: number, filePath: string, content: string): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    await writeJsonAtomic(backupPath(projectId, threadId, runId, seq), { path: filePath, content })
  }

  async function readBackup(projectId: string, runId: string, seq: number): Promise<{ path: string; content: string } | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    return await readJson<{ path: string; content: string }>(backupPath(projectId, threadId, runId, seq))
  }

  async function saveQueuedRequest(projectId: string, runId: string, value: StoredQueuedRequest): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    await writeJsonAtomic(queuedRequestPath(projectId, threadId, runId), value)
  }

  async function readQueuedRequest(projectId: string, runId: string): Promise<StoredQueuedRequest | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    return await readJson<StoredQueuedRequest>(queuedRequestPath(projectId, threadId, runId))
  }

  async function readPromptSnapshot(projectId: string, threadId: string): Promise<LocalAgentPromptSnapshot | null> {
    const value = await readJson<unknown>(promptSnapshotPath(projectId, threadId))
    return normalizePromptSnapshot(value)
  }

  async function savePromptLock(projectId: string, threadId: string, input: { initialContent: string; initialHash: string; locked: LocalAgentLockedPrompt }): Promise<void> {
    const current = await readPromptSnapshot(projectId, threadId).catch(() => null)
    const merged = lockPromptSnapshot(current, input)
    await fs.mkdir(threadDir(projectId, threadId), { recursive: true })
    await writeJsonAtomic(promptSnapshotPath(projectId, threadId), merged)
  }

  /** 子 Agent 完整轨迹：只用于界面回看，不进入父上下文。 */
  async function saveSubagentTranscript(projectId: string, threadId: string, runId: string, transcript: LocalAgentSubagentTranscript): Promise<string> {
    const target = subagentTranscriptPath(projectId, threadId, runId, transcript.callId)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await writeJsonAtomic(target, transcript)
    return target
  }

  function isSubagentTranscriptPath(filePath: string): boolean {
    const resolved = path.resolve(filePath)
    return resolved.startsWith(`${path.resolve(threadsRoot())}${path.sep}`)
  }

  async function readSubagentTranscript(filePath: string): Promise<LocalAgentSubagentTranscript | null> {
    if (!isSubagentTranscriptPath(filePath)) return null
    return await readJson<LocalAgentSubagentTranscript>(filePath)
  }

  async function deleteQueuedRequest(projectId: string, runId: string): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return
    const target = queuedRequestPath(projectId, threadId, runId)
    await queueWrite(target, async () => {
      await fs.rm(target, { force: true })
    })
  }

  /**
   * 会话级图片附件：历史的 messages/context/journal 只引用路径，图片必须活得比单次 run 久，
   * 因此落在 threads/<project>/<threadId>/attachments。
   */
  async function saveThreadImageAttachment(projectId: string, threadId: string, attachment: { id: string; mimeType: string; dataUrl: string }): Promise<string> {
    const { buffer, extension } = decodeImageAttachment(attachment)
    const dir = path.join(threadDir(projectId, threadId), 'attachments')
    await fs.mkdir(dir, { recursive: true })
    const filePath = path.join(dir, `${safePathSegment(attachment.id, 'image')}.${extension}`)
    await fs.writeFile(filePath, buffer)
    return filePath
  }

  return {
    threadDir,
    legacyRunsRoot,
    rememberRunThread,
    createRun,
    saveRunRecord,
    appendRunChange,
    readRunRecord,
    saveMessages,
    readMessages,
    saveContext,
    readContext,
    appendJournal,
    readJournal,
    appendDiagnostic,
    readDiagnostics,
    readRun,
    listRuns,
    listThreadRuns,
    getThread,
    saveBackup,
    readBackup,
    saveQueuedRequest,
    readQueuedRequest,
    deleteQueuedRequest,
    readPromptSnapshot,
    savePromptLock,
    saveSubagentTranscript,
    readSubagentTranscript,
    saveThreadImageAttachment,
  }
}

export type LocalAgentRunRepository = ReturnType<typeof createLocalAgentRunRepository>
