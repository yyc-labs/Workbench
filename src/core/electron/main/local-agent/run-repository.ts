import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentChatMessage, LocalAgentJournalEntry, LocalAgentMessage, LocalAgentRunChange, LocalAgentRunDetail, LocalAgentRunSummary } from '../../../shared/localAgent/types'
import type { LocalAgentWorkerStartRequest } from './protocol'

type StoredRunRecord = {
  summary: LocalAgentRunSummary
  changes: LocalAgentRunChange[]
}

/** 排队项的完整启动快照：磁盘是队列的唯一事实来源，重启后据此恢复。 */
export type StoredQueuedRequest = {
  request: LocalAgentWorkerStartRequest
  position: number
  createdAt: number
}

const seqCache = new Map<string, number>()

const ATTACHMENT_EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024

function safePathSegment(value: string, fallback: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || fallback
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

async function countLines(filePath: string): Promise<number> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    if (!raw) return 0
    return raw.split('\n').filter(Boolean).length
  } catch {
    return 0
  }
}

export function createLocalAgentRunRepository(getUserDataPath: () => string) {
  const runsRoot = (): string => path.join(getUserDataPath(), 'local-agent', 'runs')
  const threadsRoot = (): string => path.join(getUserDataPath(), 'local-agent', 'threads')
  const projectRoot = (projectId: string): string => path.join(runsRoot(), projectId)
  const runDir = (projectId: string, runId: string): string => path.join(projectRoot(projectId), runId)
  const threadDir = (projectId: string, threadId: string): string => path.join(threadsRoot(), safePathSegment(projectId, 'project'), safePathSegment(threadId, 'thread'))
  const recordPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'run.json')
  const messagesPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'messages.json')
  const journalPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'events.jsonl')
  const contextPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'context.json')
  const backupsDir = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'backups')
  const queuedRequestPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'queued-request.json')

  async function createRun(record: StoredRunRecord): Promise<void> {
    await writeJsonAtomic(recordPath(record.summary.projectId, record.summary.id), record)
    await writeJsonAtomic(messagesPath(record.summary.projectId, record.summary.id), [])
    seqCache.set(runKey(record.summary.projectId, record.summary.id), 0)
  }

  async function saveRunRecord(summary: LocalAgentRunSummary, changes: LocalAgentRunChange[]): Promise<void> {
    await writeJsonAtomic(recordPath(summary.projectId, summary.id), { summary, changes } satisfies StoredRunRecord)
  }

  async function readRunRecord(projectId: string, runId: string): Promise<StoredRunRecord | null> {
    return await readJson<StoredRunRecord>(recordPath(projectId, runId))
  }

  async function saveMessages(projectId: string, runId: string, messages: LocalAgentMessage[]): Promise<void> {
    await writeJsonAtomic(messagesPath(projectId, runId), messages)
  }

  async function readMessages(projectId: string, runId: string): Promise<LocalAgentMessage[]> {
    return (await readJson<LocalAgentMessage[]>(messagesPath(projectId, runId))) ?? []
  }

  async function saveContext(projectId: string, runId: string, messages: LocalAgentChatMessage[]): Promise<void> {
    await writeJsonAtomic(contextPath(projectId, runId), messages)
  }

  async function readContext(projectId: string, runId: string): Promise<LocalAgentChatMessage[] | null> {
    const messages = await readJson<LocalAgentChatMessage[]>(contextPath(projectId, runId))
    return Array.isArray(messages) ? messages : null
  }

  async function appendJournal(projectId: string, runId: string, type: string, data: Record<string, unknown> = {}): Promise<LocalAgentJournalEntry> {
    const key = runKey(projectId, runId)
    let seq = seqCache.get(key)
    if (seq === undefined) {
      seq = await countLines(journalPath(projectId, runId))
      seqCache.set(key, seq)
    }
    const entry: LocalAgentJournalEntry = { seq: seq + 1, ts: Date.now(), type, ...data }
    seqCache.set(key, entry.seq)
    await fs.mkdir(runDir(projectId, runId), { recursive: true })
    await fs.appendFile(journalPath(projectId, runId), `${JSON.stringify(entry)}\n`, 'utf8')
    return entry
  }

  async function readJournal(projectId: string, runId: string): Promise<LocalAgentJournalEntry[]> {
    try {
      const raw = await fs.readFile(journalPath(projectId, runId), 'utf8')
      return raw
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line) as LocalAgentJournalEntry
          } catch {
            return null
          }
        })
        .filter((entry): entry is LocalAgentJournalEntry => Boolean(entry))
    } catch {
      return []
    }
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
    const summaries: LocalAgentRunSummary[] = []
    const projectIds = projectId
      ? [projectId]
      : await fs
          .readdir(runsRoot(), { withFileTypes: true })
          .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
          .catch(() => [] as string[])
    for (const id of projectIds) {
      const runIds = await fs
        .readdir(projectRoot(id), { withFileTypes: true })
        .then((entries) => entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name))
        .catch(() => [] as string[])
      for (const runId of runIds) {
        const record = await readRunRecord(id, runId)
        if (record?.summary) summaries.push(record.summary)
      }
    }
    return summaries.sort((a, b) => b.startedAt - a.startedAt)
  }

  async function getThread(projectId: string, threadId: string): Promise<LocalAgentRunDetail[]> {
    const runs = (await listRuns(projectId)).filter((run) => (run.threadId ?? run.id) === threadId).sort((a, b) => a.startedAt - b.startedAt)
    const details: LocalAgentRunDetail[] = []
    for (const run of runs) {
      const detail = await readRun(projectId, run.id)
      if (detail) details.push(detail)
    }
    return details
  }

  async function saveBackup(projectId: string, runId: string, seq: number, filePath: string, content: string): Promise<void> {
    await writeJsonAtomic(path.join(backupsDir(projectId, runId), `${seq}.json`), { path: filePath, content })
  }

  async function readBackup(projectId: string, runId: string, seq: number): Promise<{ path: string; content: string } | null> {
    return await readJson<{ path: string; content: string }>(path.join(backupsDir(projectId, runId), `${seq}.json`))
  }

  async function saveQueuedRequest(projectId: string, runId: string, value: StoredQueuedRequest): Promise<void> {
    await writeJsonAtomic(queuedRequestPath(projectId, runId), value)
  }

  async function readQueuedRequest(projectId: string, runId: string): Promise<StoredQueuedRequest | null> {
    return await readJson<StoredQueuedRequest>(queuedRequestPath(projectId, runId))
  }

  async function deleteQueuedRequest(projectId: string, runId: string): Promise<void> {
    await queueWrite(queuedRequestPath(projectId, runId), async () => {
      await fs.rm(queuedRequestPath(projectId, runId), { force: true })
    })
  }

  /** 图片附件落在 run 目录下，消息/上下文只存路径；返回绝对路径。 */
  async function saveImageAttachment(projectId: string, runId: string, attachment: { id: string; mimeType: string; dataUrl: string }): Promise<string> {
    const { buffer, extension } = decodeImageAttachment(attachment)
    const dir = path.join(runDir(projectId, runId), 'attachments')
    await fs.mkdir(dir, { recursive: true })
    const filePath = path.join(dir, `${safePathSegment(attachment.id, 'image')}.${extension}`)
    await fs.writeFile(filePath, buffer)
    return filePath
  }

  /**
   * 会话级图片附件：历史的 messages/context/journal 只引用路径，图片必须活得比单次 run 久，
   * 因此落在 threads/<project>/<threadId>/attachments 而不是 run 目录。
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
    runDir,
    threadDir,
    createRun,
    saveRunRecord,
    readRunRecord,
    saveMessages,
    readMessages,
    saveContext,
    readContext,
    appendJournal,
    readJournal,
    readRun,
    listRuns,
    getThread,
    saveBackup,
    readBackup,
    saveQueuedRequest,
    readQueuedRequest,
    deleteQueuedRequest,
    saveImageAttachment,
    saveThreadImageAttachment,
  }
}

export type LocalAgentRunRepository = ReturnType<typeof createLocalAgentRunRepository>
