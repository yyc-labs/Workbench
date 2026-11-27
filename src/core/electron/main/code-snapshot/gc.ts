import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import path from 'path'
import type { CodeFileSnapshotRecord, CodeSnapshotExportResult, CodeSnapshotGcResult } from '../../../shared/codeSnapshot/types'
import { snapshotExportDirPath } from './paths'
import { isContentHash, sha256Hex, type ObjectStore } from './object-store'
import type { SnapshotIndex } from './snapshot-index'

/**
 * 生命周期（P3）：可达性回收 + 手动清空 + 导出导入。
 *
 * 回收只认「索引里还引用着的对象」，因此删转录、补抓重建、改成 delta 之后
 * 遗留下来的孤儿对象都能被清掉；没有记录指向的对象一定没人在读。
 * 删除项目不挂这里 —— 用户要求保留决定权，只把能力留在服务上待其选择。
 */

const BUNDLE_VERSION = 1
/** 导入包上限：快照本身就是文本，超过这个量级说明拿错了文件或包已被撑坏。 */
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024

type BundleObjectEntry = { hash: string; data: string }

type BundlePayload = {
  version: number
  projectId: string
  exportedAt: number
  records: CodeFileSnapshotRecord[]
  objects: BundleObjectEntry[]
}

export type CodeSnapshotGcService = {
  /** 清掉没有记录引用的对象（删转录/重抓之后调用）。 */
  prune: (projectId: string) => Promise<CodeSnapshotGcResult>
  /** 转录被删除：先摘记录，再回收随之孤立的对象。 */
  pruneSession: (projectId: string, sessionId: string) => Promise<CodeSnapshotGcResult>
  /** 手动清空该项目全部快照（记录 + 对象），正文不受影响，引用回退实时文件。 */
  clearProject: (projectId: string) => Promise<CodeSnapshotGcResult>
  exportBundle: (projectId: string, filePath?: string) => Promise<CodeSnapshotExportResult>
  importBundle: (projectId: string, filePath: string) => Promise<CodeSnapshotExportResult>
}

export type GcServiceDependencies = {
  index: SnapshotIndex
  objects: ObjectStore
}

function referencedHashes(record: CodeFileSnapshotRecord): string[] {
  return [record.objectHash, record.baseHash, record.patchHash].filter((hash): hash is string => Boolean(hash && hash.trim()))
}

function isImportable(record: CodeFileSnapshotRecord): boolean {
  return record.captureState === 'ok' && referencedHashes(record).length > 0
}

export function createCodeSnapshotGcService(deps: GcServiceDependencies): CodeSnapshotGcService {
  const { index, objects } = deps

  async function prune(projectId: string): Promise<CodeSnapshotGcResult> {
    const reachable = index.listReferencedHashes(projectId)
    const all = await objects.listObjectHashes(projectId)
    const orphans = all.filter((entry) => !reachable.has(entry.hash)).map((entry) => entry.hash)
    const removed = await objects.deleteObjects(projectId, orphans)
    return { removedObjects: removed.removed, removedRecords: 0, freedBytes: removed.freedBytes }
  }

  async function pruneSession(projectId: string, sessionId: string): Promise<CodeSnapshotGcResult> {
    const removedRecords = index.deleteBySession(projectId, sessionId)
    const pruned = await prune(projectId)
    return { ...pruned, removedRecords }
  }

  async function clearProject(projectId: string): Promise<CodeSnapshotGcResult> {
    const removedRecords = index.deleteAll(projectId)
    const all = await objects.listObjectHashes(projectId)
    const removed = await objects.deleteObjects(
      projectId,
      all.map((entry) => entry.hash),
    )
    return { removedObjects: removed.removed, removedRecords, freedBytes: removed.freedBytes }
  }

  async function exportBundle(projectId: string, filePath?: string): Promise<CodeSnapshotExportResult> {
    const records = index.listRecords(projectId).filter(isImportable)
    if (records.length === 0) {
      return { ok: false, projectId, error: 'no-snapshots' }
    }

    const wanted = new Set<string>()
    for (const record of records) {
      for (const hash of referencedHashes(record)) wanted.add(hash.toLowerCase())
    }

    const entries: BundleObjectEntry[] = []
    for (const hash of wanted) {
      const buffer = await objects.readObject(projectId, hash)
      // 对象丢了就整体放弃：半份包导进去只会得到一堆「快照不可读」。
      if (!buffer) return { ok: false, projectId, error: `missing-object:${hash.slice(0, 12)}` }
      entries.push({ hash, data: buffer.toString('base64') })
    }

    const payload: BundlePayload = { version: BUNDLE_VERSION, projectId, exportedAt: Date.now(), records, objects: entries }
    const target = filePath?.trim() || path.join(snapshotExportDirPath(), `${projectId}-${payload.exportedAt}.json`)
    try {
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, JSON.stringify(payload), 'utf-8')
    } catch (error) {
      return { ok: false, projectId, error: error instanceof Error ? error.message : String(error) }
    }
    return { ok: true, projectId, filePath: target, objectCount: entries.length, recordCount: records.length }
  }

  async function importBundle(projectId: string, filePath: string): Promise<CodeSnapshotExportResult> {
    const source = filePath.trim()
    if (!source) return { ok: false, projectId, error: 'empty-path' }
    let raw: string
    try {
      const buffer = readFileSync(source)
      if (buffer.length > MAX_BUNDLE_BYTES) {
        return { ok: false, projectId, error: 'bundle-too-large' }
      }
      raw = buffer.toString('utf-8')
    } catch (error) {
      return { ok: false, projectId, error: error instanceof Error ? error.message : String(error) }
    }

    let payload: BundlePayload
    try {
      payload = JSON.parse(raw) as BundlePayload
    } catch {
      return { ok: false, projectId, error: 'malformed-json' }
    }
    if (!payload || payload.version !== BUNDLE_VERSION || !Array.isArray(payload.records) || !Array.isArray(payload.objects)) {
      return { ok: false, projectId, error: 'unsupported-bundle' }
    }

    // 包里的 projectId 只是来源标记，落库一律挂到当前项目，否则跨机导入会串库。
    let objectCount = 0
    for (const entry of payload.objects) {
      const hash = typeof entry?.hash === 'string' ? entry.hash.trim().toLowerCase() : ''
      if (!isContentHash(hash) || typeof entry?.data !== 'string') continue
      const buffer = Buffer.from(entry.data, 'base64')
      if (sha256Hex(buffer) !== hash) continue
      const written = await objects.writeObject(projectId, buffer)
      if (written) objectCount += 1
    }

    let recordCount = 0
    for (const record of payload.records) {
      if (!record || typeof record.refKey !== 'string' || !record.refKey.trim()) continue
      const hashes = referencedHashes(record)
      if (hashes.length === 0) continue
      const missing = await Promise.all(hashes.map((hash) => objects.hasObject(projectId, hash)))
      if (missing.some((ok) => !ok)) continue
      if (index.upsert({ ...record, projectId })) recordCount += 1
    }

    return {
      ok: recordCount > 0,
      projectId,
      filePath: source,
      objectCount,
      recordCount,
      error: recordCount > 0 ? undefined : 'nothing-imported',
    } satisfies CodeSnapshotExportResult
  }

  return { prune, pruneSession, clearProject, exportBundle, importBundle }
}
