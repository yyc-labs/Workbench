import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { LocalAgentChatMessage, LocalAgentMessage } from '../../../shared/localAgent/types'
import { type LocalAgentRunRepository, rewriteStoredPaths, type StoredQueuedRequest, type StoredRunRecord } from './run-repository'

type LegacyJournalEntry = { seq?: number; ts?: number; type?: string; [key: string]: unknown }

function safePathSegment(value: string, fallback: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || fallback
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/**
 * 旧布局一次性迁移：runs/<projectId>/<runId>/ → threads/<projectId>/<threadId>/ 的追加日志。
 * 幂等：目标 runs.jsonl 已有该 runId 时只清理旧目录；可中断后重跑（消息按 id 合并、审计按 seq 去重）。
 * 迁移前需已有整目录备份。
 */
export async function migrateLegacyLocalAgentStorage(repository: LocalAgentRunRepository): Promise<{ migrated: number; cleared: number }> {
  const legacyRoot = repository.legacyRunsRoot()
  const projectEntries = await fs.readdir(legacyRoot, { withFileTypes: true }).catch(() => [])
  let migrated = 0
  let cleared = 0
  for (const projectEntry of projectEntries) {
    if (!projectEntry.isDirectory()) continue
    const projectId = projectEntry.name
    const projectDir = path.join(legacyRoot, projectId)
    const runEntries = await fs.readdir(projectDir, { withFileTypes: true }).catch(() => [])
    for (const runEntry of runEntries) {
      if (!runEntry.isDirectory()) continue
      const legacyRunDir = path.join(projectDir, runEntry.name)
      const record = await readJson<StoredRunRecord>(path.join(legacyRunDir, 'run.json'))
      if (!record?.summary?.id) continue
      const runId = record.summary.id
      // 老记录缺失 threadId：按单轮会话处理，新布局统一补齐该字段。
      const summary = { ...record.summary, threadId: record.summary.threadId ?? record.summary.id }
      const threadId = summary.threadId as string
      repository.rememberRunThread(projectId, runId, threadId)

      const existing = await repository.readRunRecord(projectId, runId)
      if (!existing) {
        // 旧 run 级附件迁到会话附件目录：文件名加 runId 前缀，改写消息/上下文里的绝对路径引用。
        const replacements = new Map<string, string>()
        const legacyAttachments = path.join(legacyRunDir, 'attachments')
        for (const name of await fs.readdir(legacyAttachments).catch(() => [])) {
          const from = path.join(legacyAttachments, name)
          const stat = await fs.stat(from).catch(() => null)
          if (!stat?.isFile()) continue
          const targetDir = path.join(repository.threadDir(projectId, threadId), 'attachments')
          await fs.mkdir(targetDir, { recursive: true })
          const to = path.join(targetDir, `${safePathSegment(runId, 'run')}-${name}`)
          await fs.copyFile(from, to)
          replacements.set(from, to)
        }

        const legacyMessages = (await readJson<LocalAgentMessage[]>(path.join(legacyRunDir, 'messages.json'))) ?? []
        if (legacyMessages.length > 0) {
          await repository.saveMessages(
            projectId,
            runId,
            legacyMessages.map((message) => rewriteStoredPaths(message, replacements)),
          )
        }

        // 审计日志逐行补上 runId，保留原 seq/ts。
        const rawJournal = await fs.readFile(path.join(legacyRunDir, 'events.jsonl'), 'utf8').catch(() => '')
        for (const line of rawJournal.split('\n')) {
          if (!line.trim()) continue
          let entry: LegacyJournalEntry
          try {
            entry = JSON.parse(line) as LegacyJournalEntry
          } catch {
            continue
          }
          const { seq, ts, type, ...rest } = entry
          await repository.appendJournal(projectId, runId, typeof type === 'string' ? type : 'legacy', rest, {
            ...(typeof ts === 'number' ? { ts } : {}),
            ...(typeof seq === 'number' ? { seq } : {}),
          })
        }

        const legacyContext = await readJson<LocalAgentChatMessage[]>(path.join(legacyRunDir, 'context.json'))
        if (legacyContext) {
          await repository.saveContext(projectId, runId, rewriteStoredPaths(legacyContext, replacements))
        }

        for (const name of await fs.readdir(path.join(legacyRunDir, 'backups')).catch(() => [])) {
          const match = /^(\d+)\.json$/.exec(name)
          if (!match) continue
          const backup = await readJson<{ path: string; content: string }>(path.join(legacyRunDir, 'backups', name))
          if (backup) await repository.saveBackup(projectId, runId, Number(match[1]), backup.path, backup.content)
        }

        const queued = await readJson<StoredQueuedRequest>(path.join(legacyRunDir, 'queued-request.json'))
        if (queued) await repository.saveQueuedRequest(projectId, runId, queued)

        for (const change of record.changes) await repository.appendRunChange(projectId, runId, change)
        // summary 最后写：它是「该 run 已迁移」的判定依据。
        await repository.saveRunRecord(summary, record.changes)
        migrated += 1
      }

      await fs.rm(legacyRunDir, { recursive: true, force: true }).catch(() => undefined)
      cleared += 1
    }
    const remaining = await fs.readdir(projectDir).catch(() => [])
    if (remaining.length === 0) await fs.rm(projectDir, { recursive: true, force: true }).catch(() => undefined)
  }
  const leftover = await fs.readdir(legacyRoot).catch(() => [])
  if (leftover.length === 0) await fs.rm(legacyRoot, { recursive: true, force: true }).catch(() => undefined)
  return { migrated, cleared }
}
