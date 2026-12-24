import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import path from 'path'
import { buildTranscriptReadmeContent, normalizeProjectFileLinks, parseProjectTranscriptFile, projectFileSessionId, projectTranscriptsDirPath, slugFromProjectFileSessionId, TRANSCRIPT_DIR_README_NAME, transcriptSlugFromFileName } from '../../../shared/transcript/transcript.projectFiles'
import { buildTranscriptSession } from '../../../shared/transcript/transcript.parser'
import type { TranscriptFileScanSummary, TranscriptSession } from '../../../shared/types'
import type { TranscriptRepository } from './transcriptRepository'

const FIRST_HEADING_PATTERN = /^#\s+(.+)$/m

function isFile(absolutePath: string): boolean {
  try {
    return statSync(absolutePath).isFile()
  } catch {
    return false
  }
}

function isProjectRelativeWithin(projectPath: string, relativePath: string): boolean {
  const relative = relativePath.trim()
  if (!relative) return false
  const absolute = path.resolve(projectPath, relative)
  const fromRoot = path.relative(projectPath, absolute)
  return Boolean(fromRoot) && !fromRoot.startsWith('..') && !path.isAbsolute(fromRoot) && isFile(absolute)
}

function toProjectResolver(projectPath: string): (targetPath: string) => string | null {
  return (targetPath: string) => {
    const normalized = targetPath.trim().replace(/\\/g, '/')
    if (!normalized) return null
    const absolute = path.resolve(projectPath, normalized)
    const fromRoot = path.relative(projectPath, absolute)
    if (!fromRoot || fromRoot.startsWith('..') || path.isAbsolute(fromRoot)) return null
    if (!isFile(absolute)) return null
    return fromRoot.split(path.sep).join('/')
  }
}

/**
 * Creates the transcripts directory on first use and drops a README describing
 * the write convention, so external tools (or humans) opening the directory
 * learn the rules without any configuration.
 */
function ensureTranscriptDirWithReadme(dirPath: string, projectPath: string): void {
  try {
    if (!existsSync(dirPath)) mkdirSync(dirPath, { recursive: true })
    const readmePath = path.join(dirPath, TRANSCRIPT_DIR_README_NAME)
    if (!existsSync(readmePath)) writeFileSync(readmePath, buildTranscriptReadmeContent(projectPath), 'utf-8')
  } catch {
    // Best effort: a missing/unwritable convention doc must not fail the scan.
  }
}

/**
 * One pass over `<project>/.yworkbench/transcripts/*.md`: parse, rebuild
 * sessions through the shared transcript parser (stable `ts-file-<slug>` ids),
 * and drop records whose file disappeared. The project files are authoritative;
 * userData storage keeps only the parsed cache.
 */
export async function scanProjectTranscriptFiles(projectId: string, projectPath: string, repository: TranscriptRepository, onSessionSaved?: (session: TranscriptSession) => void): Promise<TranscriptFileScanSummary> {
  const dirPath = projectTranscriptsDirPath(projectPath)
  const presentSlugs = new Set<string>()
  let added = 0
  let updated = 0
  let removed = 0

  ensureTranscriptDirWithReadme(dirPath, projectPath)

  if (existsSync(dirPath)) {
    let entries: string[] = []
    try {
      entries = readdirSync(dirPath)
    } catch {
      entries = []
    }

    for (const fileName of entries.slice().sort()) {
      const slug = transcriptSlugFromFileName(fileName)
      if (!slug) continue
      const filePath = path.join(dirPath, fileName)
      if (!isFile(filePath)) continue
      presentSlugs.add(slug)

      let raw: string
      try {
        raw = readFileSync(filePath, 'utf-8')
      } catch {
        continue
      }

      const parsed = parseProjectTranscriptFile(raw)
      const markdown = normalizeProjectFileLinks(parsed.markdown, toProjectResolver(projectPath)).trim()
      if (!markdown) continue

      const sessionId = projectFileSessionId(slug)
      const existing = await repository.getSession(projectId, sessionId)
      const stat = statSync(filePath, { throwIfNoEntry: false })
      const mtimeMs = Math.round(stat?.mtimeMs ?? 0)
      // File-system time is authoritative for project files; tools never need to write a timestamp.
      const fileTimeMs = Math.round(stat?.birthtimeMs || mtimeMs || Date.now())
      const title = parsed.title || FIRST_HEADING_PATTERN.exec(markdown)?.[1]?.trim() || slug
      const createdAt = existing?.createdAt || fileTimeMs

      const session = buildTranscriptSession(
        {
          projectId,
          sourceType: 'project-file',
          rawText: markdown,
          title,
          sourceLabel: parsed.sourceLabel ?? undefined,
        },
        {
          sessionId,
          projectPath,
          createdAt,
          updatedAt: mtimeMs || Date.now(),
          isProjectFilePath: (relativePath) => isProjectRelativeWithin(projectPath, relativePath),
          title,
        },
      )
      // 解析规则升级后同一份源文本也会产出不同 markdownText：一并比对，让存量会话自动重建。
      if (existing && existing.rawText === markdown && existing.title === title && existing.markdownText === session.markdownText) continue

      await repository.saveSession(session)
      try {
        onSessionSaved?.(session)
      } catch {
        // 快照登记失败不影响转录扫描本身（下次扫描会再登记）。
      }
      if (existing) updated += 1
      else added += 1
    }
  }

  const summaries = await repository.listSessions(projectId)
  for (const summary of summaries) {
    if (summary.sourceType !== 'project-file') continue
    const slug = slugFromProjectFileSessionId(summary.id)
    if (slug && presentSlugs.has(slug)) continue
    if (await repository.deleteSession(projectId, summary.id)) removed += 1
  }

  return {
    projectId,
    projectPath,
    added,
    updated,
    removed,
    changed: added + updated + removed > 0,
  }
}
