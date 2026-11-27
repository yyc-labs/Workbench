import type { CodeFileSnapshotRecord, CodeSnapshotCompareResult, CodeSnapshotContentResult, CodeSnapshotReadFallback, CodeSnapshotSummary } from '../../../shared/codeSnapshot/types'
import { readProjectFile } from '../project-file/read-write-service'
import { applyTextPatch } from './delta'
import type { ObjectStore } from './object-store'
import { sha256Hex } from './object-store'
import type { SnapshotIndex } from './snapshot-index'

/** 快照存的是抓取时刻的原始字节，仅在展示前剥 BOM，不做换行归一（行号要和锚点一致）。 */
function decodeSnapshotText(buffer: Buffer): string {
  const text = buffer.toString('utf-8')
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

function isMissingFileError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

type LiveRead = { content?: string; fileMissing: boolean; error?: string }

export type CodeSnapshotResolveService = {
  /** 打开引用：优先快照，缺失/损坏回退实时文件（无记录时用 fallback 定位文件），并在返回值里标明内容来源。 */
  getContent: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotContentResult>
  /** 「对比当前工作区」独立入口：并列返回快照与实时内容，不做静默刷新。 */
  compareWithLive: (refKey: string, fallback?: CodeSnapshotReadFallback) => Promise<CodeSnapshotCompareResult>
  listBySession: (projectId: string, sessionId: string) => CodeSnapshotSummary[]
}

export type ResolveServiceDependencies = {
  index: SnapshotIndex
  objects: ObjectStore
  getProjectPathById: (projectId: string) => string | null
}

export function createCodeSnapshotResolveService(deps: ResolveServiceDependencies): CodeSnapshotResolveService {
  const { index, objects } = deps

  async function readLive(projectId: string, relativePath: string): Promise<LiveRead> {
    const projectPath = deps.getProjectPathById(projectId)
    if (!projectPath) return { fileMissing: false, error: 'project-unavailable' }
    try {
      const result = await readProjectFile(projectPath, relativePath)
      // base64 载荷（图片/PDF/音视频）不是代码文本，回给抽屉只会渲染成一串乱码，宁可留空走各自的预览分支。
      const isText = result.encoding !== 'base64' && result.kind !== 'unsupported' && result.kind !== 'excluded'
      return { content: isText ? result.content : undefined, fileMissing: false }
    } catch (error) {
      return { fileMissing: isMissingFileError(error), error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 快照不可用时的回退：正文仍可读，只是内容来自工作区，来源如实标注。 */
  async function liveFallback(record: CodeFileSnapshotRecord | null, refKey: string, source: CodeSnapshotContentResult['source'], fallback?: CodeSnapshotReadFallback, note?: string): Promise<CodeSnapshotContentResult> {
    // 没有记录时（未参与快照的转录、被清空的快照）只能靠调用方给出的路径读实时文件。
    const livePath = record?.sourcePath || fallback?.relativePath || ''
    const liveProjectId = record?.projectId || fallback?.projectId || ''
    const live: LiveRead = livePath && liveProjectId ? await readLive(liveProjectId, livePath) : { fileMissing: false }
    const result: CodeSnapshotContentResult = { refKey, source }
    if (record) {
      result.captureState = record.captureState
      if (record.skipReason) result.skipReason = record.skipReason
    }
    if (note) result.error = note
    if (live.content !== undefined) result.content = live.content
    if (live.fileMissing) result.fileMissing = true
    if (record) {
      result.sourcePath = record.sourcePath
      result.startLine = record.startLine
      result.endLine = record.endLine
    }
    return result
  }

  async function rebuildFromObjects(record: CodeFileSnapshotRecord): Promise<{ text?: string; reason?: 'missing' | 'corrupt' }> {
    if (record.storageType === 'blob') {
      const buffer = record.objectHash ? await objects.readObject(record.projectId, record.objectHash) : null
      if (!buffer) return { reason: 'missing' }
      // 对象库本身按内容寻址存储，readObject 已复核一次；这里再对 contentHash 是防「抓错内容」。
      if (record.contentHash && sha256Hex(buffer) !== record.contentHash) return { reason: 'corrupt' }
      return { text: decodeSnapshotText(buffer) }
    }

    if (record.storageType === 'delta') {
      const baseBuffer = record.baseHash ? await objects.readObject(record.projectId, record.baseHash) : null
      const patchBuffer = record.patchHash ? await objects.readObject(record.projectId, record.patchHash) : null
      if (!baseBuffer || !patchBuffer) return { reason: 'missing' }
      const rebuilt = applyTextPatch(baseBuffer.toString('utf-8'), patchBuffer.toString('utf-8'), record.baseHash)
      if (rebuilt === null) return { reason: 'corrupt' }
      if (record.contentHash && sha256Hex(Buffer.from(rebuilt, 'utf-8')) !== record.contentHash) return { reason: 'corrupt' }
      return { text: rebuilt }
    }

    return { reason: 'missing' }
  }

  async function getContent(refKey: string, fallback?: CodeSnapshotReadFallback): Promise<CodeSnapshotContentResult> {
    const record = index.get(refKey)
    if (!record) return liveFallback(null, refKey, 'snapshot-missing', fallback)
    if (record.captureState !== 'ok') {
      const source = record.captureState === 'pending' ? 'snapshot-missing' : 'live'
      return liveFallback(record, refKey, source, fallback, record.error)
    }

    const rebuilt = await rebuildFromObjects(record)
    if (rebuilt.reason) {
      return liveFallback(record, refKey, rebuilt.reason === 'missing' ? 'snapshot-missing' : 'snapshot-corrupt', fallback)
    }

    return {
      refKey,
      source: 'snapshot',
      content: rebuilt.text,
      sourcePath: record.sourcePath,
      startLine: record.startLine,
      endLine: record.endLine,
      capturedAt: record.capturedAt,
      captureTrigger: record.captureTrigger,
      baselineKind: record.baselineKind,
      byteSize: record.byteSize,
    }
  }

  async function compareWithLive(refKey: string, fallback?: CodeSnapshotReadFallback): Promise<CodeSnapshotCompareResult> {
    const record = index.get(refKey)
    const snapshot = await getContent(refKey, fallback)
    const shown = snapshot.source === 'snapshot'
    // 回退路径下 getContent 已经读过工作区文件，直接复用；快照命中时才额外读一次实时内容。
    let live: LiveRead
    if (!shown && snapshot.content !== undefined) {
      live = { content: snapshot.content, fileMissing: snapshot.fileMissing === true }
    } else {
      const relativePath = record?.sourcePath || fallback?.relativePath || ''
      const projectId = record?.projectId || fallback?.projectId || ''
      live = relativePath && projectId ? await readLive(projectId, relativePath) : { fileMissing: false }
    }
    return {
      refKey,
      sourcePath: snapshot.sourcePath,
      snapshotSource: snapshot.source,
      snapshotContent: shown ? snapshot.content : undefined,
      snapshotCapturedAt: shown ? snapshot.capturedAt : undefined,
      liveContent: live.content,
      liveFileMissing: live.fileMissing,
    }
  }

  function listBySession(projectId: string, sessionId: string): CodeSnapshotSummary[] {
    return index.listBySession(projectId, sessionId).map((record) => ({
      refKey: record.refKey,
      captureState: record.captureState,
      storageType: record.storageType,
      sourcePath: record.sourcePath,
      lineAnchor: record.lineAnchor,
      capturedAt: record.capturedAt,
      captureTrigger: record.captureTrigger,
      byteSize: record.byteSize,
      skipReason: record.skipReason,
    }))
  }

  return { getContent, compareWithLive, listBySession }
}
