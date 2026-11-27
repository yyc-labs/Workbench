import { RUN_TASK_CONFIG_DIR_NAME } from '../../../shared/runTasks'
import { buildLineAnchor, buildRefKey } from '../../../shared/codeSnapshot/objectKey'
import { PROJECT_FILE_SESSION_ID_PREFIX } from '../../../shared/transcript/transcript.projectFiles'
import type { CaptureCodeSnapshotRequest, CaptureCodeSnapshotResult, CodeFileSnapshotRecord, CodeSnapshotSkipReason } from '../../../shared/codeSnapshot/types'
import { MAX_TEXT_FILE_SIZE, ProjectFileServiceError, containsBinaryNullByte, inferPreviewKindFromPath, isLikelyBinaryByExtension, openValidatedFileHandle, toPosixRelativePath } from '../project-file/shared'
import type { ObjectStore } from './object-store'
import { sha256Hex } from './object-store'
import type { SnapshotIndex } from './snapshot-index'

/** 图片/PDF/音视频/docx 不进文本快照：v1 只保留锚点，打开时回退实时文件。 */
const NON_TEXT_KINDS = new Set(['image', 'pdf', 'video', 'audio', 'docx'])
const NON_TEXT_SKIP: CodeSnapshotSkipReason = 'non-text'

export type StoragePlanInput = {
  projectId: string
  projectPath: string
  relativePath: string
  /** 抓取时刻的完整文件字节，未做任何换行归一。 */
  content: Buffer
}

export type StoragePlan = {
  storageType: 'blob' | 'delta'
  /** blob：完整对象 hash。 */
  objectHash?: string
  /** delta：基线对象 + patch 对象，两者都必须已落在对象库里。 */
  baseHash?: string
  patchHash?: string
  sourceCommit?: string
  sourceBlobOid?: string
  baselineKind: 'git-head' | 'none'
}

/** 缺省策略：整文件不可变对象（无 git / git 不可用时同样成立）。 */
async function planBlobOnly(objects: ObjectStore, input: StoragePlanInput): Promise<StoragePlan | null> {
  const written = await objects.writeObject(input.projectId, input.content)
  if (!written) return null
  return { storageType: 'blob', objectHash: written.hash, baselineKind: 'none' }
}

export type CodeSnapshotCaptureService = {
  capture: (request: CaptureCodeSnapshotRequest) => Promise<CaptureCodeSnapshotResult>
}

export type CaptureServiceDependencies = {
  index: SnapshotIndex
  objects: ObjectStore
  getProjectPathById: (projectId: string) => string | null
  /** P2 注入 git 基线 + patch 规划器；不注入则整文件存对象。 */
  planStorage?: (input: StoragePlanInput) => Promise<StoragePlan | null>
}

function isSnapshotScope(sessionId: string): boolean {
  // 只有 .yworkbench/transcripts 扫描所得的转录参与快照（会话输出、外部导入不参与）。
  return sessionId.startsWith(PROJECT_FILE_SESSION_ID_PREFIX)
}

function isSelfReferential(relativePath: string): boolean {
  const posix = toPosixRelativePath(relativePath)
  return posix === RUN_TASK_CONFIG_DIR_NAME || posix.startsWith(`${RUN_TASK_CONFIG_DIR_NAME}/`)
}

function toRecord(request: CaptureCodeSnapshotRequest, refKey: string, lineAnchor: string, patch: Partial<CodeFileSnapshotRecord>): CodeFileSnapshotRecord {
  const startLine = Math.max(1, Math.floor(Number.isFinite(request.startLine) ? request.startLine : 1))
  return {
    refKey,
    projectId: request.projectId,
    sessionId: request.sessionId,
    sourcePath: toPosixRelativePath(request.relativePath),
    lineAnchor,
    startLine,
    endLine: Math.max(startLine, Math.floor(Number.isFinite(request.endLine as number) ? (request.endLine as number) : startLine)),
    contentHash: '',
    captureState: 'pending',
    storageType: 'none',
    byteSize: 0,
    capturedAt: Date.now(),
    captureTrigger: request.trigger,
    baselineKind: 'none',
    ...patch,
  }
}

export function createCodeSnapshotCaptureService(deps: CaptureServiceDependencies): CodeSnapshotCaptureService {
  const { index, objects } = deps

  const persistSkipped = (request: CaptureCodeSnapshotRequest, refKey: string, lineAnchor: string, skipReason: CodeSnapshotSkipReason): CaptureCodeSnapshotResult => {
    const record = toRecord(request, refKey, lineAnchor, { captureState: 'skipped', skipReason })
    index.upsert(record)
    return { ok: false, refKey, captureState: 'skipped', skipReason }
  }

  const capture = async (request: CaptureCodeSnapshotRequest): Promise<CaptureCodeSnapshotResult> => {
    const relativePath = toPosixRelativePath(request.relativePath || '')
    const startLine = Math.max(1, Math.floor(Number.isFinite(request.startLine) ? request.startLine : 1))
    const lineAnchor = request.lineAnchor || buildLineAnchor(startLine, request.endLine)
    const refKey =
      request.refKey ||
      buildRefKey({
        sessionId: request.sessionId,
        relativePath,
        lineAnchor,
        occurrence: Math.max(0, Math.floor(Number.isFinite(request.occurrence as number) ? (request.occurrence as number) : 0)),
      })

    const existing = index.get(refKey)
    // 抓取一次即定格：文件后来怎么改都不动历史快照，界面也不提供覆盖入口（force 只用于已读不出来的记录）。
    if (!request.force && existing && (existing.captureState === 'ok' || existing.captureState === 'skipped')) {
      return {
        ok: existing.captureState === 'ok',
        refKey,
        captureState: existing.captureState,
        storageType: existing.storageType,
        skipReason: existing.skipReason,
        byteSize: existing.byteSize,
      }
    }

    if (!relativePath) {
      return persistSkipped(request, refKey, lineAnchor, 'missing')
    }
    if (!isSnapshotScope(request.sessionId)) {
      return persistSkipped(request, refKey, lineAnchor, 'source-out-of-scope')
    }
    if (isSelfReferential(relativePath)) {
      return persistSkipped(request, refKey, lineAnchor, 'self-referential')
    }

    const projectPath = deps.getProjectPathById(request.projectId)
    if (!projectPath) {
      return persistSkipped(request, refKey, lineAnchor, 'outside-root')
    }

    let content: Buffer
    let normalizedPath = relativePath
    try {
      const opened = await openValidatedFileHandle(projectPath, relativePath)
      normalizedPath = opened.normalizedRelativePath
      if (opened.stat.size > MAX_TEXT_FILE_SIZE) {
        await opened.fileHandle.close().catch(() => {})
        return persistSkipped(request, refKey, lineAnchor, 'oversized')
      }
      if (NON_TEXT_KINDS.has(inferPreviewKindFromPath(normalizedPath)) || isLikelyBinaryByExtension(normalizedPath)) {
        await opened.fileHandle.close().catch(() => {})
        return persistSkipped(request, refKey, lineAnchor, NON_TEXT_SKIP)
      }
      if (await containsBinaryNullByte(opened.fileHandle)) {
        await opened.fileHandle.close().catch(() => {})
        return persistSkipped(request, refKey, lineAnchor, NON_TEXT_SKIP)
      }
      content = await opened.fileHandle.readFile()
      await opened.fileHandle.close().catch(() => {})
    } catch (error) {
      if (error instanceof ProjectFileServiceError || (error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        // ENOENT 由 fs.realpath 直接抛出（未包成 ProjectFileServiceError），同样属于「文件不在了」。
        const reason: CodeSnapshotSkipReason = (error as NodeJS.ErrnoException)?.code === 'ENOENT' || /not exist|no such file|missing/i.test((error as Error).message) ? 'missing' : 'outside-root'
        return persistSkipped({ ...request, relativePath: normalizedPath }, refKey, lineAnchor, reason)
      }
      const record = toRecord({ ...request, relativePath: normalizedPath }, refKey, lineAnchor, {
        captureState: 'failed',
        error: error instanceof Error ? error.message : String(error),
      })
      index.upsert(record)
      return { ok: false, refKey, captureState: 'failed', error: record.error }
    }

    const storageInput = { projectId: request.projectId, projectPath, relativePath: normalizedPath, content }
    const planStorage = async (): Promise<StoragePlan | null> => (deps.planStorage ? deps.planStorage(storageInput) : planBlobOnly(objects, storageInput))
    let plan: StoragePlan | null = null
    try {
      plan = await planStorage()
    } catch {
      plan = null
    }
    if (!plan) {
      const record = toRecord({ ...request, relativePath: normalizedPath }, refKey, lineAnchor, {
        captureState: 'failed',
        error: 'object-write-failed',
      })
      index.upsert(record)
      return { ok: false, refKey, captureState: 'failed', error: 'Failed to persist snapshot object.' }
    }

    const record = toRecord({ ...request, relativePath: normalizedPath }, refKey, lineAnchor, {
      captureState: 'ok',
      contentHash: sha256Hex(content),
      storageType: plan.storageType,
      objectHash: plan.objectHash,
      baseHash: plan.baseHash,
      patchHash: plan.patchHash,
      sourceCommit: plan.sourceCommit,
      sourceBlobOid: plan.sourceBlobOid,
      baselineKind: plan.baselineKind,
      byteSize: content.length,
      capturedAt: Date.now(),
    })
    index.upsert(record)
    return { ok: true, refKey, captureState: 'ok', storageType: plan.storageType, byteSize: content.length }
  }

  return { capture }
}
