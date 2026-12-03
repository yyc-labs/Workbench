import { buildLineAnchor } from '../../../shared/codeSnapshot/objectKey'
import type { BackfillCodeSnapshotResult, CaptureCodeSnapshotRequest, CaptureCodeSnapshotResult, CodeSnapshotCompareResult, CodeSnapshotContentResult, CodeSnapshotExportResult, CodeSnapshotGcResult, CodeSnapshotReadFallback, CodeSnapshotSummary, ProjectSnapshotStats } from '../../../shared/codeSnapshot/types'
import type { TranscriptReference, TranscriptSourceType } from '../../../shared/types'
import { isBackgroundAccessAllowed } from '../wsl-background-access'
import { createCodeSnapshotBackfillQueue } from './backfill-queue'
import { createCodeSnapshotCaptureService } from './capture-service'
import { type CodeSnapshotGcService, createCodeSnapshotGcService } from './gc'
import { createGitBaselinePlanner, type GitBaselineReader } from './git-baseline'
import { createObjectStore, type ObjectStore } from './object-store'
import { createCodeSnapshotResolveService } from './resolve-service'
import { openSnapshotIndex, type SessionPendingSeed, type SnapshotIndex } from './snapshot-index'

/** 只有 .yworkbench/transcripts 扫描所得转录参与快照，其它来源保持「引用即实时文件」。 */
const SNAPSHOT_SOURCE_TYPE: TranscriptSourceType = 'project-file'

export type CodeSnapshotService = {
  capture: (request: CaptureCodeSnapshotRequest) => Promise<CaptureCodeSnapshotResult>
  /** 扫描侧调用：登记未抓过的引用并排一趟后台回填，不同步抓文件。 */
  seedSession: (args: { projectId: string; sessionId: string; sourceType: TranscriptSourceType; references: TranscriptReference[] }) => number
  getContent: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotContentResult>
  compareWithLive: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotCompareResult>
  listSession: (projectId: string, sessionId: string) => CodeSnapshotSummary[]
  stats: (projectId: string) => Promise<ProjectSnapshotStats>
  /** 设置页总览：对索引里出现过的每个项目各取一次占用。 */
  statsAll: () => Promise<ProjectSnapshotStats[]>
  /** 转录删除后回收孤立对象（由转录仓储回调触发）。 */
  pruneSession: (projectId: string, sessionId: string) => Promise<CodeSnapshotGcResult>
  /** 手动回收：不传 projectId 则清全部项目，返回汇总。 */
  prune: (projectId?: string) => Promise<CodeSnapshotGcResult>
  /** 手动清空：只删快照，转录正文与引用锚点保持不变。 */
  clearProject: (projectId: string) => Promise<CodeSnapshotGcResult>
  exportSnapshots: (projectId: string, filePath?: string) => Promise<CodeSnapshotExportResult>
  importSnapshots: (projectId: string, filePath: string) => Promise<CodeSnapshotExportResult>
  /** 手动触发一趟回填（设置页/诊断用），不等后台节奏。 */
  backfillNow: (projectId: string) => Promise<BackfillCodeSnapshotResult>
  /** 应用启动后把上次没抓完的续跑掉。 */
  resumeBackfill: () => Promise<number>
  dispose: () => void
}

export type CodeSnapshotServiceDependencies = {
  getProjectPathById: (projectId: string) => string | null
  /** P2 注入 git 基线读取器（只读 rev-parse/cat-file）；缺省整文件存对象。 */
  gitBaseline?: GitBaselineReader
}

function toSeed(reference: TranscriptReference, projectId: string): SessionPendingSeed {
  const startLine = Math.max(1, Math.floor(Number.isFinite(reference.lineNumber) ? (reference.lineNumber as number) : 1))
  return {
    refKey: reference.refKey,
    projectId,
    sessionId: reference.sessionId,
    sourcePath: reference.relativePath,
    lineAnchor: buildLineAnchor(startLine),
    startLine,
    endLine: startLine,
    captureTrigger: 'backfill',
  }
}

export function createCodeSnapshotService(deps: CodeSnapshotServiceDependencies): CodeSnapshotService {
  let index: SnapshotIndex | null = null
  let objects: ObjectStore | null = null
  let captureService: ReturnType<typeof createCodeSnapshotCaptureService> | null = null
  let resolveService: ReturnType<typeof createCodeSnapshotResolveService> | null = null
  let backfillQueue: ReturnType<typeof createCodeSnapshotBackfillQueue> | null = null
  let gcService: CodeSnapshotGcService | null = null

  // 目录/建库失败不能让转录扫描挂掉（照 ensureTranscriptDirWithReadme 的降级姿态）：
  // 打开失败只置空，本会话快照能力降级为「引用即实时文件」。
  function ensure(): { index: SnapshotIndex; objects: ObjectStore } | null {
    if (index && objects) return { index, objects }
    try {
      index = openSnapshotIndex()
      objects = createObjectStore()
      captureService = createCodeSnapshotCaptureService({
        index,
        objects,
        getProjectPathById: deps.getProjectPathById,
        planStorage: deps.gitBaseline ? createGitBaselinePlanner({ reader: deps.gitBaseline, objects }) : undefined,
      })
      resolveService = createCodeSnapshotResolveService({ index, objects, getProjectPathById: deps.getProjectPathById })
      backfillQueue = createCodeSnapshotBackfillQueue({
        index,
        capture: captureService,
        hasProject: (projectId) => Boolean(deps.getProjectPathById(projectId)),
        isWslAsleep: (projectId) => !isBackgroundAccessAllowed(deps.getProjectPathById(projectId) ?? ''),
      })
      gcService = createCodeSnapshotGcService({ index, objects })
      return { index, objects }
    } catch {
      index = null
      objects = null
      gcService = null
      return null
    }
  }

  async function buildStats(state: { index: SnapshotIndex; objects: ObjectStore }, projectId: string): Promise<ProjectSnapshotStats> {
    const counts = state.index.counts(projectId)
    const objectList = await state.objects.listObjectHashes(projectId)
    return {
      projectId,
      objectBytes: objectList.reduce((sum, entry) => sum + entry.bytes, 0),
      objectCount: objectList.length,
      captured: counts.ok,
      pending: counts.pending,
      failed: counts.failed,
      skipped: counts.skipped,
    }
  }

  return {
    capture: async (request) => {
      const state = ensure()
      if (!state || !captureService) {
        return { ok: false, refKey: request.refKey || '', captureState: 'failed', error: 'Snapshot storage is unavailable.' }
      }
      return captureService.capture(request)
    },

    seedSession: ({ projectId, sessionId, sourceType, references }) => {
      const state = ensure()
      if (!state || !backfillQueue) return 0
      if (sourceType !== SNAPSHOT_SOURCE_TYPE || references.length === 0) return 0
      const seen = new Set<string>()
      const seeds: SessionPendingSeed[] = []
      for (const reference of references) {
        if (!reference.refKey || !reference.relativePath || seen.has(reference.refKey)) continue
        seen.add(reference.refKey)
        seeds.push(toSeed(reference, projectId))
      }
      return backfillQueue.seed(seeds)
    },

    getContent: async (refKey, fallback) => {
      const state = ensure()
      if (!state || !resolveService) return { refKey, source: 'snapshot-missing' }
      return resolveService.getContent(refKey, fallback)
    },

    compareWithLive: async (refKey, fallback) => {
      const state = ensure()
      if (!state || !resolveService) {
        return { refKey, snapshotSource: 'snapshot-missing', liveFileMissing: false }
      }
      return resolveService.compareWithLive(refKey, fallback)
    },

    listSession: (projectId, sessionId) => {
      const state = ensure()
      if (!state) return []
      return state.index.listBySession(projectId, sessionId).map((record) => ({
        refKey: record.refKey,
        captureState: record.captureState,
        storageType: record.storageType,
        sourcePath: record.sourcePath,
        lineAnchor: record.lineAnchor,
        capturedAt: record.capturedAt,
        captureTrigger: record.captureTrigger,
        byteSize: record.byteSize,
        skipReason: record.skipReason,
      })) satisfies CodeSnapshotSummary[]
    },

    stats: async (projectId) => {
      const state = ensure()
      if (!state) return { projectId, objectBytes: 0, objectCount: 0, captured: 0, pending: 0, failed: 0, skipped: 0 }
      return buildStats(state, projectId)
    },

    statsAll: async () => {
      const state = ensure()
      if (!state) return []
      const projectIds = state.index.listProjectIds()
      return Promise.all(projectIds.map((projectId) => buildStats(state, projectId)))
    },

    pruneSession: async (projectId, sessionId) => {
      const state = ensure()
      if (!state || !gcService) return { removedObjects: 0, removedRecords: 0, freedBytes: 0 }
      return gcService.pruneSession(projectId, sessionId)
    },

    prune: async (projectId) => {
      const state = ensure()
      const total = { removedObjects: 0, removedRecords: 0, freedBytes: 0 }
      if (!state || !gcService) return total
      for (const target of projectId ? [projectId] : state.index.listProjectIds()) {
        const result = await gcService.prune(target)
        total.removedObjects += result.removedObjects
        total.removedRecords += result.removedRecords
        total.freedBytes += result.freedBytes
      }
      return total
    },

    clearProject: async (projectId) => {
      const state = ensure()
      if (!state || !gcService) return { removedObjects: 0, removedRecords: 0, freedBytes: 0 }
      return gcService.clearProject(projectId)
    },

    exportSnapshots: async (projectId, filePath) => {
      const state = ensure()
      if (!state || !gcService) return { ok: false, projectId, error: 'storage-unavailable' }
      return gcService.exportBundle(projectId, filePath)
    },

    importSnapshots: async (projectId, filePath) => {
      const state = ensure()
      if (!state || !gcService) return { ok: false, projectId, error: 'storage-unavailable' }
      return gcService.importBundle(projectId, filePath)
    },

    backfillNow: async (projectId) => {
      const state = ensure()
      if (!state || !backfillQueue) return { attempted: 0, captured: 0, skipped: 0, failed: 0 }
      return backfillQueue.runPass(projectId)
    },

    resumeBackfill: async () => {
      const state = ensure()
      if (!state || !backfillQueue) return 0
      return backfillQueue.resume()
    },

    dispose: () => {
      backfillQueue?.dispose()
      index?.close()
      index = null
      objects = null
      gcService = null
      captureService = null
      resolveService = null
      backfillQueue = null
    },
  }
}
