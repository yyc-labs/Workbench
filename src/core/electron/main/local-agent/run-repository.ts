import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentChatMessage, LocalAgentJournalEntry, LocalAgentMessage, LocalAgentRunChange, LocalAgentRunDetail, LocalAgentRunSummary } from '../../../shared/localAgent/types'

type StoredRunRecord = {
  summary: LocalAgentRunSummary
  changes: LocalAgentRunChange[]
}

const seqCache = new Map<string, number>()

function runKey(projectId: string, runId: string): string {
  return `${projectId}\u0000${runId}`
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(temporary, JSON.stringify(value, null, 2), 'utf8')
  try {
    await fs.rename(temporary, filePath)
  } catch (error) {
    if (process.platform !== 'win32') throw error
    // Windows does not always replace an existing file with rename().
    await fs.rm(filePath, { force: true })
    await fs.rename(temporary, filePath)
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
  const projectRoot = (projectId: string): string => path.join(runsRoot(), projectId)
  const runDir = (projectId: string, runId: string): string => path.join(projectRoot(projectId), runId)
  const recordPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'run.json')
  const messagesPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'messages.json')
  const journalPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'events.jsonl')
  const contextPath = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'context.json')
  const backupsDir = (projectId: string, runId: string): string => path.join(runDir(projectId, runId), 'backups')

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

  return {
    runDir,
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
  }
}

export type LocalAgentRunRepository = ReturnType<typeof createLocalAgentRunRepository>
