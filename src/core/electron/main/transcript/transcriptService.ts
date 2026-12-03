import { statSync } from 'fs'
import path from 'path'
import { buildTranscriptSession } from '../../../shared/transcript/transcript.parser'
import type { TranscriptExternalImportPayload, TranscriptFileReference, TranscriptFileScanSummary, TranscriptImportedEvent, TranscriptImportPayload, TranscriptSession, TranscriptSessionSummary, TranscriptSourceType, TranscriptUpdatePayload } from '../../../shared/types'
import { isBackgroundAccessAllowed } from '../wsl-background-access'
import { scanProjectTranscriptFiles } from './transcriptFileScanner'
import { normalizeTranscriptProjectPath } from './transcriptPathMatch'
import type { TranscriptRepository } from './transcriptRepository'

type TranscriptServiceDependencies = {
  repository: TranscriptRepository
  getProjectIdByPath: (projectPath: string) => string | null
  getProjectPathById: (projectId: string) => string | null
  listProjects: () => Array<{ projectId: string; projectPath: string }>
  /** 扫描落盘一份 project-file 转录后回调（代码引用快照据此登记待抓引用，不在扫描里同步抓文件）。 */
  onProjectFileSession?: (session: TranscriptSession) => void
}

export interface TranscriptService {
  importTranscript: (payload: TranscriptImportPayload) => Promise<TranscriptSession>
  importExternalTranscript: (payload: TranscriptExternalImportPayload) => Promise<TranscriptImportedEvent>
  rescanProjectTranscriptFiles: (projectPath: string) => Promise<TranscriptFileScanSummary | null>
  rescanProjectTranscriptFilesById: (projectId: string) => Promise<TranscriptFileScanSummary[]>
  rescanAllProjectTranscriptFiles: () => Promise<TranscriptFileScanSummary[]>
  listProjectTranscripts: (projectId: string) => Promise<TranscriptSessionSummary[]>
  listProjectTranscriptFileReferences: (projectId: string, relativePath: string) => Promise<TranscriptFileReference[]>
  listAllTranscripts: () => Promise<Array<{ projectId: string; summaries: TranscriptSessionSummary[] }>>
  getTranscript: (projectId: string, transcriptId: string) => Promise<TranscriptSession | null>
  updateTranscript: (payload: TranscriptUpdatePayload) => Promise<TranscriptSession>
  deleteTranscript: (projectId: string, transcriptId: string) => Promise<boolean>
}

function isProjectFilePath(projectPath: string, relativePath: string): boolean {
  try {
    return statSync(path.join(projectPath, relativePath)).isFile()
  } catch {
    return false
  }
}

function rebuildSessionIfNeeded(session: TranscriptSession, projectPath: string): TranscriptSession {
  const rebuilt = buildTranscriptSession(
    {
      projectId: session.projectId,
      sourceType: session.sourceType,
      rawText: session.rawText,
      title: session.title,
    },
    {
      sessionId: session.id,
      projectPath,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      isProjectFilePath: (relativePath) => isProjectFilePath(projectPath, relativePath),
      title: session.title,
    },
  )

  if (rebuilt.markdownText === session.markdownText && JSON.stringify(rebuilt.references) === JSON.stringify(session.references)) {
    return session
  }

  return rebuilt
}

function createSessionId(): string {
  const random = Math.random().toString(36).slice(2, 10)
  return `ts-${Date.now().toString(36)}-${random}`
}

function normalizeFilesystemPath(value: string): string {
  return path.resolve(value.trim())
}

function normalizeTimestamp(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return Date.now()
  const truncated = Math.trunc(numeric)
  const date = new Date(truncated)
  return Number.isNaN(date.getTime()) ? Date.now() : truncated
}

function isTranscriptSourceType(value: unknown): value is TranscriptSourceType {
  return value === 'process-output' || value === 'tmux-capture' || value === 'agent-hook' || value === 'manual-markdown' || value === 'imported-file' || value === 'project-file'
}

function normalizeTitle(payload: TranscriptImportPayload): string {
  const explicit = payload.title?.trim()
  if (explicit) return explicit
  const sourceLabel = payload.sourceLabel?.trim()
  if (sourceLabel) return sourceLabel
  switch (payload.sourceType) {
    case 'process-output':
      return 'Process Output Transcript'
    case 'tmux-capture':
      return 'Tmux Capture Transcript'
    case 'agent-hook':
      return 'Agent Hook Transcript'
    case 'manual-markdown':
      return 'Manual Markdown Transcript'
    case 'imported-file':
      return 'Imported Transcript'
    case 'project-file':
      return 'Project Transcript'
    default:
      return 'Transcript'
  }
}

function validateImportPayload(payload: TranscriptImportPayload): TranscriptImportPayload {
  const projectId = typeof payload.projectId === 'string' ? payload.projectId.trim() : ''
  const rawText = typeof payload.rawText === 'string' ? payload.rawText : ''
  if (!projectId) {
    throw new Error('Transcript import requires a project id.')
  }
  if (!rawText.trim()) {
    throw new Error('Transcript import requires non-empty raw text.')
  }
  return {
    ...payload,
    projectId,
    rawText,
  }
}

function validateUpdatePayload(payload: TranscriptUpdatePayload): TranscriptUpdatePayload {
  const projectId = typeof payload.projectId === 'string' ? payload.projectId.trim() : ''
  const transcriptId = typeof payload.transcriptId === 'string' ? payload.transcriptId.trim() : ''
  const rawText = typeof payload.rawText === 'string' ? payload.rawText : ''
  const title = typeof payload.title === 'string' ? payload.title.trim() : undefined

  if (!projectId) {
    throw new Error('Transcript update requires a project id.')
  }
  if (!transcriptId) {
    throw new Error('Transcript update requires a transcript id.')
  }
  if (!rawText.trim()) {
    throw new Error('Transcript update requires non-empty raw text.')
  }

  return {
    projectId,
    transcriptId,
    rawText,
    title,
  }
}

export function createTranscriptService(deps: TranscriptServiceDependencies): TranscriptService {
  const importNormalizedTranscript = async (inputPayload: TranscriptImportPayload): Promise<TranscriptSession> => {
    const payload = validateImportPayload(inputPayload)
    const projectPath = deps.getProjectPathById(payload.projectId)
    if (!projectPath) {
      throw new Error(`Unknown project id: ${payload.projectId}`)
    }

    const createdAt = normalizeTimestamp(payload.capturedAt)
    const sessionId = createSessionId()
    const title = normalizeTitle(payload)
    const session = buildTranscriptSession(payload, {
      sessionId,
      projectPath,
      createdAt,
      isProjectFilePath: (relativePath) => isProjectFilePath(projectPath, relativePath),
      title,
    })

    await deps.repository.saveSession(session)
    return session
  }

  const getTranscript = async (projectId: string, transcriptId: string): Promise<TranscriptSession | null> => {
    const session = await deps.repository.getSession(projectId, transcriptId)
    if (!session) return null

    const projectPath = deps.getProjectPathById(projectId)
    if (!projectPath) {
      return session
    }

    const rebuilt = rebuildSessionIfNeeded(session, projectPath)
    if (rebuilt === session) {
      return session
    }

    await deps.repository.saveSession(rebuilt)
    return rebuilt
  }

  return {
    importTranscript: importNormalizedTranscript,

    importExternalTranscript: async (inputPayload) => {
      const projectIdFromPayload = typeof inputPayload.projectId === 'string' ? inputPayload.projectId.trim() : ''
      const projectPathFromPayload = typeof inputPayload.projectPath === 'string' && inputPayload.projectPath.trim() ? normalizeFilesystemPath(inputPayload.projectPath) : ''
      const resolvedProjectId = projectIdFromPayload || (projectPathFromPayload ? (deps.getProjectIdByPath(projectPathFromPayload) ?? '') : '')
      if (!resolvedProjectId) {
        throw new Error('Transcript import requires a valid projectId or registered projectPath.')
      }
      const registeredProjectPath = deps.getProjectPathById(resolvedProjectId)
      if (!registeredProjectPath) {
        throw new Error(`Unknown project id: ${resolvedProjectId}`)
      }
      if (projectPathFromPayload && normalizeTranscriptProjectPath(normalizeFilesystemPath(registeredProjectPath)) !== normalizeTranscriptProjectPath(projectPathFromPayload)) {
        throw new Error('Provided projectPath does not match the registered project.')
      }
      const sourceType = isTranscriptSourceType(inputPayload.sourceType) ? inputPayload.sourceType : 'imported-file'
      const session = await importNormalizedTranscript({
        projectId: resolvedProjectId,
        sourceType,
        rawText: inputPayload.rawText,
        title: inputPayload.title,
        sourceLabel: inputPayload.sourceLabel,
        processId: inputPayload.processId,
        capturedAt: inputPayload.capturedAt,
      })
      return {
        session,
        openViewer: Boolean(inputPayload.openViewer),
      }
    },

    listProjectTranscripts: async (projectId) => {
      return deps.repository.listSessions(projectId)
    },

    rescanProjectTranscriptFiles: async (projectPath) => {
      const normalized = normalizeFilesystemPath(projectPath)
      const projectId = deps.getProjectIdByPath(normalized)
      if (!projectId) return null
      return scanProjectTranscriptFiles(projectId, normalized, deps.repository, deps.onProjectFileSession)
    },

    rescanProjectTranscriptFilesById: async (projectId) => {
      const projectPath = deps.getProjectPathById(projectId)
      if (!projectPath) return []
      try {
        return [await scanProjectTranscriptFiles(projectId, projectPath, deps.repository, deps.onProjectFileSession)]
      } catch {
        return []
      }
    },

    rescanAllProjectTranscriptFiles: async () => {
      const results: TranscriptFileScanSummary[] = []
      for (const project of deps.listProjects()) {
        // 批扫是后台行为：休眠 WSL 项目跳过（UNC 一碰就冷启动），打开项目时会走单项目重扫。
        if (!isBackgroundAccessAllowed(project.projectPath)) continue
        try {
          results.push(await scanProjectTranscriptFiles(project.projectId, project.projectPath, deps.repository, deps.onProjectFileSession))
        } catch {
          // One project's scan failure must not abort the batch.
        }
      }
      return results
    },

    listProjectTranscriptFileReferences: async (projectId, relativePath) => {
      const normalizedPath = typeof relativePath === 'string' ? relativePath.trim() : ''
      if (!normalizedPath) return []

      const summaries = await deps.repository.listSessions(projectId)
      const references: TranscriptFileReference[] = []
      for (const summary of summaries) {
        if (summary.referenceCount <= 0) continue
        const session = await getTranscript(projectId, summary.id)
        if (!session) continue

        for (const reference of session.references) {
          if (reference.relativePath.trim() !== normalizedPath) continue
          references.push({
            transcriptId: session.id,
            transcriptTitle: session.title,
            reference: {
              id: reference.id,
              relativePath: reference.relativePath,
              lineNumber: reference.lineNumber,
              column: reference.column,
              label: reference.label,
              refKey: reference.refKey,
            },
          })
        }
      }
      return references
    },

    listAllTranscripts: async () => {
      return deps.repository.listAllSessions()
    },

    getTranscript,

    updateTranscript: async (inputPayload) => {
      const payload = validateUpdatePayload(inputPayload)
      const existing = await deps.repository.getSession(payload.projectId, payload.transcriptId)
      if (!existing) {
        throw new Error(`Unknown transcript id: ${payload.transcriptId}`)
      }

      const projectPath = deps.getProjectPathById(payload.projectId)
      if (!projectPath) {
        throw new Error(`Unknown project id: ${payload.projectId}`)
      }

      const nextTitle = payload.title || existing.title
      const nextSession = buildTranscriptSession(
        {
          projectId: payload.projectId,
          sourceType: existing.sourceType,
          rawText: payload.rawText,
          title: nextTitle,
        },
        {
          sessionId: existing.id,
          projectPath,
          createdAt: existing.createdAt,
          updatedAt: Date.now(),
          isProjectFilePath: (relativePath) => isProjectFilePath(projectPath, relativePath),
          title: nextTitle,
        },
      )

      await deps.repository.saveSession(nextSession)
      return nextSession
    },

    deleteTranscript: async (projectId, transcriptId) => {
      return deps.repository.deleteSession(projectId, transcriptId)
    },
  }
}
