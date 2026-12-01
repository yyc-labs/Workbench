import path from 'node:path'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import type { FilePreviewHistoryEntry } from '../../../shared/types'
import { classifyFilePreviewPath } from '../../../shared/filePreviewRules'

const MAX_HISTORY_ENTRIES = 80

export class FilePreviewRepository {
  private readonly filePath: string
  private readonly legacyMarkdownHistoryPath: string

  constructor(userDataPath: string) {
    this.filePath = path.join(userDataPath, 'file-preview', 'history.json')
    this.legacyMarkdownHistoryPath = path.join(userDataPath, 'markdown-documents', 'history.json')
  }

  async list(): Promise<FilePreviewHistoryEntry[]> {
    try {
      const raw = await readFile(this.filePath, 'utf8')
      const entries = JSON.parse(raw)
      if (!Array.isArray(entries)) return []
      return entries.filter((entry): entry is FilePreviewHistoryEntry => typeof entry?.path === 'string' && typeof entry?.normalizedPath === 'string' && typeof entry?.displayName === 'string' && typeof entry?.kind === 'string' && typeof entry?.lastOpenedAt === 'number')
    } catch {
      return this.seedLegacyMarkdownHistory()
    }
  }

  /** 首次使用时把 Markdown 页面遗留的最近打开记录迁移进来，保留用户的打开历史。 */
  private async seedLegacyMarkdownHistory(): Promise<FilePreviewHistoryEntry[]> {
    try {
      const raw = await readFile(this.legacyMarkdownHistoryPath, 'utf8')
      const legacy = JSON.parse(raw)
      if (!Array.isArray(legacy)) return []
      const entries = legacy
        .filter((entry): entry is { path: string; normalizedPath: string; displayName: string; lastOpenedAt: number; lastKnownMtimeMs?: number; missing?: boolean } => typeof entry?.path === 'string' && typeof entry?.normalizedPath === 'string' && typeof entry?.displayName === 'string' && typeof entry?.lastOpenedAt === 'number')
        .map((entry): FilePreviewHistoryEntry | null => {
          const kind = classifyFilePreviewPath(entry.path)
          if (!kind) return null
          return { path: entry.path, normalizedPath: entry.normalizedPath, displayName: entry.displayName, kind, lastOpenedAt: entry.lastOpenedAt, lastKnownMtimeMs: entry.lastKnownMtimeMs, missing: entry.missing }
        })
        .filter((entry): entry is FilePreviewHistoryEntry => entry !== null)
      if (entries.length === 0) return []
      await this.save(entries)
      return entries
    } catch {
      return []
    }
  }

  async save(entries: FilePreviewHistoryEntry[]): Promise<void> {
    const directory = path.dirname(this.filePath)
    await mkdir(directory, { recursive: true })
    const temporaryPath = `${this.filePath}.tmp`
    await writeFile(temporaryPath, JSON.stringify(entries.slice(0, MAX_HISTORY_ENTRIES), null, 2), 'utf8')
    await rename(temporaryPath, this.filePath)
  }

  async record(entry: FilePreviewHistoryEntry): Promise<FilePreviewHistoryEntry[]> {
    const entries = (await this.list()).filter((item) => item.normalizedPath !== entry.normalizedPath)
    entries.unshift(entry)
    await this.save(entries)
    return entries
  }

  async remove(normalizedPath: string): Promise<FilePreviewHistoryEntry[]> {
    const entries = (await this.list()).filter((entry) => entry.normalizedPath !== normalizedPath)
    await this.save(entries)
    return entries
  }

  async clear(): Promise<void> {
    await this.save([])
  }
}
