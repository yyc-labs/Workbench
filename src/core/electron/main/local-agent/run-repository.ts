import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { LocalAgentArchivedThread, LocalAgentChatMessage, LocalAgentJournalEntry, LocalAgentMessage, LocalAgentRunChange, LocalAgentRunDetail, LocalAgentRunSummary, LocalAgentStorageCompactResult, LocalAgentSubagentTranscript } from '../../../shared/localAgent/types'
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
 *     contexts/<runId>.json.gz    该轮真正送出的上下文快照（gzip，每会话只留最近若干份）
 *     backups/<runId>-<seq>.json  撤销用备份指针
 *     backups/blobs/<sha256>.gz   备份内容仓库（同一份内容只存一份）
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
/** 每个 run 最近一次落盘的 summary 指纹 + 当时 runs.jsonl 的 size/mtime：只有文件没被别人动过才敢跳过重复写。 */
const summaryWriteCache = new LruCache<string, { fingerprint: string; size: number; mtimeMs: number }>(MAX_CACHED_RUN_KEYS)

/** 上下文快照保留份数的默认值：设置项 `maxContextsPerThread` 可覆盖（-1 = 不限）。 */
const DEFAULT_CONTEXT_RETENTION = 12
/** -1 = 不限：与 `MIN_LOCAL_AGENT_MAX_CONTEXTS_PER_THREAD` 对齐。 */
const UNLIMITED_CONTEXT_RETENTION = -1
/** 上下文快照后缀：全量 JSON 按 gzip 落盘，读取时透明解压。 */
const CONTEXT_FILE_SUFFIX = '.json.gz'
/** 备份内容仓库目录：按 sha256 内容寻址，同一份内容多轮写入只存一份。 */
const BACKUP_BLOB_DIR = 'blobs'
/** 压实写锁：压实与追加写互斥；进程被杀留下的陈旧锁自动让路。 */
const COMPACT_LOCK_NAME = '.compact.lock'
const COMPACT_LOCK_STALE_MS = 60_000
/** 小于这个大小的追加日志不值得重写。 */
const COMPACT_MIN_BYTES = 256 * 1024
/** 只有能省下 15% 以上才重写，避免无意义的 IO。 */
const COMPACT_MAX_RATIO = 0.85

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

/** 已知的 threads 根：写盘时据此把文件路径反推到会话目录（多个仓库实例共享）。 */
const knownThreadsRoots = new Set<string>()

function threadDirOfPath(filePath: string): string | null {
  const resolved = path.resolve(filePath)
  for (const root of knownThreadsRoots) {
    if (!resolved.startsWith(`${root}${path.sep}`)) continue
    const segments = path.relative(root, resolved).split(path.sep)
    if (segments.length < 3) return null
    return path.join(root, segments[0], segments[1])
  }
  return null
}

/**
 * 压实与追加写的互斥：压实重写会话日志期间，追加写短暂等待（上限 2s），
 * 否则 append 可能落在被 rename 替换掉的旧文件上而默默丢失。
 * 锁是本进程自己持有时不等待：压实在持锁期间的落盘必须能直接写进去。
 */
async function waitForCompaction(filePath: string): Promise<void> {
  const dir = threadDirOfPath(filePath)
  if (!dir) return
  const lock = path.join(dir, COMPACT_LOCK_NAME)
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const stat = await fs.stat(lock).catch(() => null)
    if (!stat) return
    if (Date.now() - stat.mtimeMs > COMPACT_LOCK_STALE_MS) return
    const owner = await readJson<{ pid?: number }>(lock)
    if (owner?.pid === process.pid) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** 原生原子写：同目录唯一临时文件 + rename；不经过压实闸门，供压实本身使用。 */
async function writeBytesAtomic(filePath: string, data: string | Buffer): Promise<void> {
  await queueWrite(filePath, async () => {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    // 唯一临时名：并发写同一毫秒也不会撞名。
    const temporary = `${filePath}.tmp-${process.pid}-${randomUUID()}`
    await fs.writeFile(temporary, data)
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

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await waitForCompaction(filePath)
  await writeBytesAtomic(filePath, JSON.stringify(value, null, 2))
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.stat(target)
    return true
  } catch {
    return false
  }
}

async function readGzipText(filePath: string): Promise<string | null> {
  try {
    return gunzipSync(await fs.readFile(filePath)).toString('utf8')
  } catch {
    return null
  }
}

async function readGzipJson<T>(filePath: string): Promise<T | null> {
  const raw = await readGzipText(filePath)
  if (raw === null) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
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
  // 压实重写期间让路：否则 append 可能落在被替换掉的旧文件上。
  await waitForCompaction(filePath)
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

type LineKey = (line: Record<string, unknown>) => string | null

/**
 * 追加日志的键：同一个键只保留最后一次 upsert。读路径（readThreadSummaries/readThreadMessages/...）
 * 本来就是「按 id/seq 取最后一条」，所以去重重写不改变任何语义。
 */
const LOG_COMPACTORS: Array<[string, LineKey]> = [
  ['runs.jsonl', (line) => (typeof line.runId === 'string' ? line.runId : null)],
  [
    'messages.jsonl',
    (line) => {
      const message = line.message as { id?: unknown } | undefined
      return typeof line.runId === 'string' && typeof message?.id === 'string' ? `${line.runId}\u0000${message.id}` : null
    },
  ],
  ['events.jsonl', (line) => (typeof line.runId === 'string' && typeof line.seq === 'number' ? `${line.runId}\u0000${line.seq}` : null)],
  [
    'changes.jsonl',
    (line) => {
      const change = line.change as { seq?: unknown } | undefined
      return typeof line.runId === 'string' && typeof change?.seq === 'number' ? `${line.runId}\u0000${change.seq}` : null
    },
  ],
]

/**
 * 文件级去重重写：先算能省多少，不够格就不动；替换前再 stat 一次，
 * 快照后被追加过就放弃（绝不覆盖未知内容）。返回重写前后的字节数。
 */
async function compactJsonLines(filePath: string, keyOf: LineKey, minBytes = COMPACT_MIN_BYTES): Promise<{ before: number; after: number; compacted: boolean }> {
  const before = await fs.stat(filePath).catch(() => null)
  if (!before?.isFile()) return { before: 0, after: 0, compacted: false }
  if (before.size < minBytes) return { before: before.size, after: before.size, compacted: false }
  const raw = await fs.readFile(filePath, 'utf8').catch(() => null)
  if (raw === null) return { before: before.size, after: before.size, compacted: false }
  const order: string[] = []
  const byKey = new Map<string, string>()
  let duplicates = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    const key = keyOf(parsed as Record<string, unknown>)
    if (!key) continue
    if (byKey.has(key)) duplicates += 1
    else order.push(key)
    byKey.set(key, line)
  }
  if (duplicates === 0) return { before: before.size, after: before.size, compacted: false }
  const next = Buffer.from(`${order.map((key) => byKey.get(key)).join('\n')}\n`, 'utf8')
  if (next.byteLength > before.size * COMPACT_MAX_RATIO) return { before: before.size, after: before.size, compacted: false }
  const verify = await fs.stat(filePath).catch(() => null)
  if (!verify || verify.size !== before.size || verify.mtimeMs !== before.mtimeMs) return { before: before.size, after: before.size, compacted: false }
  await writeBytesAtomic(filePath, next)
  return { before: before.size, after: next.byteLength, compacted: true }
}

/** 抢会话级压实锁：另一个进程正在压实时直接跳过；陈旧锁（进程被杀）由当前进程接管。 */
async function acquireCompactLock(dir: string): Promise<string | null> {
  const lock = path.join(dir, COMPACT_LOCK_NAME)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await fs.writeFile(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { encoding: 'utf8', flag: 'wx' })
      return lock
    } catch {
      const stat = await fs.stat(lock).catch(() => null)
      if (stat && Date.now() - stat.mtimeMs < COMPACT_LOCK_STALE_MS) return null
      await fs.rm(lock, { force: true }).catch(() => undefined)
    }
  }
  return null
}

/** 数据根由调用方给定（home 下）：仓库不再自己拼接目录名，存储位置只有一个决定点。 */
export function createLocalAgentRunRepository(getDataRootPath: () => string) {
  const rootDir = (): string => getDataRootPath()
  const threadsRoot = (): string => path.join(rootDir(), 'threads')
  // 压实闸门需要把任意文件路径反推到会话目录：注册一次即可，多个仓库实例各注册自己的根。
  knownThreadsRoots.add(path.resolve(threadsRoot()))
  const legacyRunsRoot = (): string => path.join(rootDir(), 'runs')
  const projectThreadsDir = (projectId: string): string => path.join(threadsRoot(), safePathSegment(projectId, 'project'))
  const threadDir = (projectId: string, threadId: string): string => path.join(projectThreadsDir(projectId), safePathSegment(threadId, 'thread'))
  const runsFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'runs.jsonl')
  const changesFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'changes.jsonl')
  const messagesFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'messages.jsonl')
  const journalFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'events.jsonl')
  const diagnosticsFile = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'diagnostics.jsonl')
  const contextsDir = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'contexts')
  const contextPath = (projectId: string, threadId: string, runId: string): string => path.join(contextsDir(projectId, threadId), `${safePathSegment(runId, 'run')}${CONTEXT_FILE_SUFFIX}`)
  /** 旧版本未压缩落盘的上下文：只读兼容，压实时会就地转成 gzip。 */
  const legacyContextPath = (projectId: string, threadId: string, runId: string): string => path.join(contextsDir(projectId, threadId), `${safePathSegment(runId, 'run')}.json`)
  const backupsDir = (projectId: string, threadId: string): string => path.join(threadDir(projectId, threadId), 'backups')
  const backupPath = (projectId: string, threadId: string, runId: string, seq: number): string => path.join(backupsDir(projectId, threadId), `${safePathSegment(runId, 'run')}-${seq}.json`)
  /** 备份内容仓库：内容寻址，同一份内容多轮写入只存一份 gzip。 */
  const backupBlobPath = (projectId: string, threadId: string, sha256: string): string => path.join(backupsDir(projectId, threadId), BACKUP_BLOB_DIR, `${sha256}.gz`)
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
    summaryWriteCache.delete(runKey(summary.projectId, summary.id))
  }

  /** changes 走 changes.jsonl（recordChange 时追加），这里只落 summary 的 upsert。 */
  async function saveRunRecord(summary: LocalAgentRunSummary, _changes: LocalAgentRunChange[]): Promise<void> {
    const threadId = threadIdOf(summary)
    rememberRunThread(summary.projectId, summary.id, threadId)
    const key = runKey(summary.projectId, summary.id)
    const filePath = runsFile(summary.projectId, threadId)
    const line = JSON.stringify({ runId: summary.id, summary } satisfies RunRecordLine)
    const fingerprint = createHash('sha1').update(line).digest('hex')
    // 同内容重复落盘（状态/步骤都没变）没有信息量，但只有「文件仍是我们上次写下的样子」才能跳：
    // 另一个进程（worker）追加过就必须写，否则它写的 summary 会被当成我们这一条。
    const previous = summaryWriteCache.get(key)
    if (previous?.fingerprint === fingerprint) {
      const current = await fs.stat(filePath).catch(() => null)
      if (current && current.size === previous.size && current.mtimeMs === previous.mtimeMs) return
    }
    await appendJsonLines(filePath, [line])
    const written = await fs.stat(filePath).catch(() => null)
    if (written) summaryWriteCache.set(key, { fingerprint, size: written.size, mtimeMs: written.mtimeMs })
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

  /**
   * 上下文快照按 gzip 落盘：它是全量 JSON（含工具输出），未压缩时单份可达 1MB 以上，
   * 而只在续聊/回看时才读，压缩比通常 8-12 倍，属于纯赚。
   */
  async function saveContext(projectId: string, runId: string, messages: LocalAgentChatMessage[]): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    await waitForCompaction(contextPath(projectId, threadId, runId))
    await writeBytesAtomic(contextPath(projectId, threadId, runId), gzipSync(Buffer.from(JSON.stringify(messages), 'utf8')))
    await pruneContexts(projectId, threadId)
  }

  async function readContext(projectId: string, runId: string): Promise<LocalAgentChatMessage[] | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    const compressed = await readGzipJson<LocalAgentChatMessage[]>(contextPath(projectId, threadId, runId))
    if (Array.isArray(compressed)) return compressed
    // 旧版本未压缩的 .json：只读兼容，压实时会转成 gzip。
    const plain = await readJson<LocalAgentChatMessage[]>(legacyContextPath(projectId, threadId, runId))
    return Array.isArray(plain) ? plain : null
  }

  /** 上下文快照保留份数：由设置热更新；-1 表示不限（任何 <1 的值都不回收）。 */
  let contextRetention = DEFAULT_CONTEXT_RETENTION

  /** 设置项落点：主进程与 worker 各自拿到配置后调用一次，不跨进程共享状态。 */
  function setContextRetention(count: number | null | undefined): void {
    const next = Math.trunc(Number(count))
    contextRetention = Number.isFinite(next) && next >= UNLIMITED_CONTEXT_RETENTION ? next : DEFAULT_CONTEXT_RETENTION
  }

  /** 每会话只留最近 N 份上下文快照：读路径只碰最近几轮，更老的重建价值低于占盘成本。-1 = 不限。 */
  async function pruneContexts(projectId: string, threadId: string): Promise<number> {
    if (contextRetention < 1) return 0
    const dir = contextsDir(projectId, threadId)
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.json') || name.endsWith('.json.gz'))
    if (names.length <= contextRetention) return 0
    const stamped = await Promise.all(
      names.map(async (name) => {
        const stat = await fs.stat(path.join(dir, name)).catch(() => null)
        return stat ? { name, mtimeMs: stat.mtimeMs } : null
      }),
    )
    const kept = stamped.filter((item): item is { name: string; mtimeMs: number } => item !== null).sort((a, b) => b.mtimeMs - a.mtimeMs)
    let pruned = 0
    for (const item of kept.slice(contextRetention)) {
      await fs.rm(path.join(dir, item.name), { force: true }).catch(() => undefined)
      pruned += 1
    }
    return pruned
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

  /**
   * 归档索引：项目级一份 `archived-threads.json` = `{ [threadId]: { at, title, projectPath } }`。
   * 归档只影响列表可见性，不碰会话正文（消息/上下文/备份照旧），所以恢复是零成本的。
   * 标题与项目路径是归档时的快照：设置页看归档列表不需要再把整份 run 列表读回来。
   */
  const archivedThreadsFile = (projectId: string): string => path.join(projectThreadsDir(projectId), 'archived-threads.json')

  async function readArchivedThreadIndex(projectId: string): Promise<Record<string, { at: number; title?: string; projectPath?: string }>> {
    const value = await readJson<Record<string, { at?: unknown; title?: unknown; projectPath?: unknown }>>(archivedThreadsFile(projectId))
    if (!value || typeof value !== 'object') return {}
    const out: Record<string, { at: number; title?: string; projectPath?: string }> = {}
    for (const [threadId, entry] of Object.entries(value)) {
      const at = typeof entry?.at === 'number' && Number.isFinite(entry.at) ? entry.at : null
      if (at === null) continue
      out[threadId] = {
        at,
        title: typeof entry?.title === 'string' ? entry.title : undefined,
        projectPath: typeof entry?.projectPath === 'string' ? entry.projectPath : undefined,
      }
    }
    return out
  }

  async function listArchivedThreads(projectId?: string): Promise<LocalAgentArchivedThread[]> {
    const projectIds = projectId ? [projectId] : await listProjectIds()
    const out: LocalAgentArchivedThread[] = []
    for (const id of projectIds) {
      for (const [threadId, entry] of Object.entries(await readArchivedThreadIndex(id))) {
        out.push({ projectId: id, threadId, archivedAt: entry.at, title: entry.title ?? '', projectPath: entry.projectPath ?? '' })
      }
    }
    return out.sort((a, b) => b.archivedAt - a.archivedAt)
  }

  /** 归档/恢复：索引按会话 id 收敛写，重复归档保留首次时间。 */
  async function setThreadArchived(projectId: string, threadId: string, archived: boolean, snapshot: { title?: string; projectPath?: string } = {}): Promise<void> {
    const index = await readArchivedThreadIndex(projectId)
    const current = index[threadId]
    if (archived) {
      if (current) return
      index[threadId] = { at: Date.now(), title: snapshot.title, projectPath: snapshot.projectPath }
    } else {
      if (!current) return
      delete index[threadId]
    }
    await fs.mkdir(projectThreadsDir(projectId), { recursive: true })
    await writeJsonAtomic(archivedThreadsFile(projectId), index)
  }

  /** 清掉 run 级缓存：删除或线程整体删除后，旧指纹/序号不能再被当成有效基线。 */
  function forgetRun(projectId: string, runId: string): void {
    const key = runKey(projectId, runId)
    seqCache.delete(key)
    messageWriteCache.delete(key)
    summaryWriteCache.delete(key)
    threadByRun.delete(key)
  }

  /** 追加日志按 runId 过滤重写：损坏行保持原样，只有确实删掉了记录才落盘。 */
  async function removeRunLines(filePath: string, runId: string): Promise<void> {
    const raw = await fs.readFile(filePath, 'utf8').catch(() => null)
    if (raw === null) return
    let removed = false
    const kept: string[] = []
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line) as { runId?: unknown }
        if (parsed?.runId === runId) {
          removed = true
          continue
        }
      } catch {
        // 半行/损坏行：保留，避免顺手丢掉无法解析的内容。
      }
      kept.push(line)
    }
    if (!removed) return
    await writeBytesAtomic(filePath, kept.length > 0 ? `${kept.join('\n')}\n` : '')
  }

  /** 删除单轮后回收无人引用的备份内容；仍在其它指针里的 blob 必须保留。 */
  async function pruneOrphanBackupBlobs(projectId: string, threadId: string): Promise<void> {
    const dir = backupsDir(projectId, threadId)
    const blobDir = path.join(dir, BACKUP_BLOB_DIR)
    const blobNames = (await fs.readdir(blobDir).catch(() => [] as string[])).filter((name) => name.endsWith('.gz'))
    if (blobNames.length === 0) return
    const referenced = new Set<string>()
    for (const name of (await fs.readdir(dir).catch(() => [] as string[])).filter((entry) => entry.endsWith('.json'))) {
      const pointer = await readJson<{ sha256?: unknown }>(path.join(dir, name))
      if (typeof pointer?.sha256 === 'string') referenced.add(pointer.sha256)
    }
    for (const name of blobNames) {
      if (referenced.has(name.slice(0, -'.gz'.length))) continue
      await fs.rm(path.join(blobDir, name), { force: true }).catch(() => undefined)
    }
  }

  /**
   * 删除单个 run：五份追加日志按 runId 过滤，再清该轮独占的上下文、备份指针、排队快照与子代理轨迹。
   * 调用方必须保证该轮没有活动/排队执行；返回剩余 run 数，供上层决定是否连会话一起删。
   */
  async function deleteRun(projectId: string, runId: string): Promise<{ threadId: string; remainingRuns: number } | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    const folder = safePathSegment(threadId, 'thread')
    const remaining = (await readThreadSummaries(projectId, folder)).filter((summary) => summary.id !== runId)
    const dir = threadDir(projectId, threadId)
    const segment = safePathSegment(runId, 'run')
    for (const name of ['runs.jsonl', 'changes.jsonl', 'messages.jsonl', 'events.jsonl', 'diagnostics.jsonl']) {
      await removeRunLines(path.join(dir, name), runId)
    }
    await Promise.all([fs.rm(path.join(contextsDir(projectId, threadId), `${segment}${CONTEXT_FILE_SUFFIX}`), { force: true }), fs.rm(legacyContextPath(projectId, threadId, runId), { force: true }), fs.rm(queuedRequestPath(projectId, threadId, runId), { force: true })])
    const backupDir = backupsDir(projectId, threadId)
    for (const name of await fs.readdir(backupDir).catch(() => [] as string[])) {
      if (name.startsWith(`${segment}-`) && name.endsWith('.json')) await fs.rm(path.join(backupDir, name), { force: true })
    }
    const subagentDir = path.join(dir, 'subagents')
    for (const name of await fs.readdir(subagentDir).catch(() => [] as string[])) {
      if (name.startsWith(`${segment}__`) && name.endsWith('.json')) await fs.rm(path.join(subagentDir, name), { force: true })
    }
    await pruneOrphanBackupBlobs(projectId, threadId)
    forgetRun(projectId, runId)
    return { threadId, remainingRuns: remaining.length }
  }

  /** 删除整个会话目录（含消息/上下文/备份/附件/归档索引条目）；调用方保证没有活动运行。 */
  async function deleteThread(projectId: string, threadId: string): Promise<boolean> {
    const folder = safePathSegment(threadId, 'thread')
    const dir = threadDir(projectId, threadId)
    if (!(await pathExists(dir))) return false
    const summaries = await readThreadSummaries(projectId, folder)
    await fs.rm(dir, { recursive: true, force: true })
    for (const summary of summaries) forgetRun(projectId, summary.id)
    const index = await readArchivedThreadIndex(projectId)
    if (index[threadId]) {
      delete index[threadId]
      await writeJsonAtomic(archivedThreadsFile(projectId), index)
    }
    return true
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

  /**
   * 写前备份：内容按 sha256 存进内容仓库（gzip），seq 文件只留指针。
   * 同一个文件被反复改动、或不同轮次改回同样内容时都不会重复占盘，指针文件也只几百字节。
   */
  async function saveBackup(projectId: string, runId: string, seq: number, filePath: string, content: string): Promise<void> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) throw new Error('Run not found.')
    const sha256 = createHash('sha256').update(content, 'utf8').digest('hex')
    const blobPath = backupBlobPath(projectId, threadId, sha256)
    if (!(await pathExists(blobPath))) await writeBytesAtomic(blobPath, gzipSync(Buffer.from(content, 'utf8')))
    await writeJsonAtomic(backupPath(projectId, threadId, runId, seq), { path: filePath, sha256, bytes: Buffer.byteLength(content, 'utf8') })
  }

  /** 读备份：新格式按 sha256 取内容仓库，旧格式（内联 content）继续可读。 */
  async function readBackup(projectId: string, runId: string, seq: number): Promise<{ path: string; content: string } | null> {
    const threadId = await resolveThreadId(projectId, runId)
    if (!threadId) return null
    const pointer = await readJson<{ path?: string; sha256?: string; content?: string }>(backupPath(projectId, threadId, runId, seq))
    if (!pointer?.path) return null
    if (typeof pointer.content === 'string') return { path: pointer.path, content: pointer.content }
    if (!pointer.sha256) return null
    const content = await readGzipText(backupBlobPath(projectId, threadId, pointer.sha256))
    return content === null ? null : { path: pointer.path, content }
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

  /** 旧版本未压缩的 context.json 就地转 gzip：解析不了的保留原文件，不拿坏数据换体积。 */
  async function compressLegacyContexts(projectId: string, threadId: string): Promise<number> {
    const dir = contextsDir(projectId, threadId)
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.json'))
    let converted = 0
    for (const name of names) {
      const source = path.join(dir, name)
      const target = `${source}.gz`
      const raw = await fs.readFile(source).catch(() => null)
      if (!raw) continue
      try {
        JSON.parse(raw.toString('utf8'))
      } catch {
        continue
      }
      if (!(await pathExists(target))) await writeBytesAtomic(target, gzipSync(raw))
      await fs.rm(source, { force: true }).catch(() => undefined)
      converted += 1
    }
    return converted
  }

  /**
   * 旧版本把备份正文直接内联在 `<runId>-<seq>.json` 里：就地改成「指针 + 内容仓库」，
   * 读路径不用变，同一份内容在多轮之间还能合并成一份 gzip。
   */
  async function convertLegacyBackups(projectId: string, threadId: string): Promise<number> {
    const dir = backupsDir(projectId, threadId)
    const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((name) => name.endsWith('.json'))
    let converted = 0
    for (const name of names) {
      const filePath = path.join(dir, name)
      const pointer = await readJson<{ path?: string; sha256?: string; content?: string }>(filePath)
      // 已经是指针格式（或坏文件）就跳过。
      if (!pointer?.path || typeof pointer.content !== 'string' || pointer.sha256) continue
      const sha256 = createHash('sha256').update(pointer.content, 'utf8').digest('hex')
      const blobPath = backupBlobPath(projectId, threadId, sha256)
      if (!(await pathExists(blobPath))) await writeBytesAtomic(blobPath, gzipSync(Buffer.from(pointer.content, 'utf8')))
      await writeJsonAtomic(filePath, { path: pointer.path, sha256, bytes: Buffer.byteLength(pointer.content, 'utf8') })
      converted += 1
    }
    return converted
  }

  /**
   * 压实存储：旧上下文转 gzip、上下文只留最近 N 份、旧内联备份转内容仓库、
   * 追加日志按最后一条重写。产出的仍是同一套读取契约，因此不改任何上层逻辑；
   * 锁 + 写前 stat 校验保证不会吐掉并发写入。
   */
  async function compactThreadStorage(options: { minBytes?: number } = {}): Promise<LocalAgentStorageCompactResult> {
    const projectIds = await listProjectIds()
    let threads = 0
    let compactedFiles = 0
    let bytesBefore = 0
    let bytesAfter = 0
    let prunedContexts = 0
    let convertedBackups = 0
    for (const id of projectIds) {
      for (const folder of await listThreadFolders(id)) {
        const dir = path.join(projectThreadsDir(id), folder)
        const lock = await acquireCompactLock(dir)
        if (!lock) continue
        try {
          threads += 1
          prunedContexts += await compressLegacyContexts(id, folder)
          prunedContexts += await pruneContexts(id, folder)
          convertedBackups += await convertLegacyBackups(id, folder)
          for (const [name, keyOf] of LOG_COMPACTORS) {
            const result = await compactJsonLines(path.join(dir, name), keyOf, options.minBytes)
            if (!result.compacted) continue
            compactedFiles += 1
            bytesBefore += result.before
            bytesAfter += result.after
          }
        } catch (error) {
          return { ok: false, threads, compactedFiles, bytesBefore, bytesAfter, prunedContexts, convertedBackups, error: error instanceof Error ? error.message : String(error) }
        } finally {
          await fs.rm(lock, { force: true }).catch(() => undefined)
        }
      }
    }
    return { ok: true, threads, compactedFiles, bytesBefore, bytesAfter, prunedContexts, convertedBackups }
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
    listArchivedThreads,
    setThreadArchived,
    deleteRun,
    deleteThread,
    getThread,
    saveBackup,
    readBackup,
    compactThreadStorage,
    setContextRetention,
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
