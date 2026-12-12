import type { SnapshotIndexPayload, SnapshotRecord } from './snapshot-types'

/**
 * 快照缓存：
 * - 同一 tab 只有最新快照拥有写权限，旧快照保留只读（search / node / 分页）；
 * - TTL + LRU 上限，避免长期积累；
 * - Document Epoch 由调用方（面板服务）提供，导航后旧快照一律 `SNAPSHOT_STALE`。
 */

export const SNAPSHOT_TTL_MS = 30 * 60_000
export const SNAPSHOT_MAX_RECORDS = 40

export interface SnapshotStoreOptions {
  maxRecords?: number
  ttlMs?: number
  now?: () => number
}

let snapshotSeq = 0

export function createSnapshotStore(options: SnapshotStoreOptions = {}) {
  const maxRecords = options.maxRecords ?? SNAPSHOT_MAX_RECORDS
  const ttlMs = options.ttlMs ?? SNAPSHOT_TTL_MS
  const now = options.now ?? Date.now
  const records = new Map<string, SnapshotRecord>()
  const latestByTab = new Map<string, string>()

  function isExpired(record: SnapshotRecord): boolean {
    return now() - record.lastAccessAt > ttlMs
  }

  function drop(id: string): void {
    const record = records.get(id)
    if (!record) return
    records.delete(id)
    if (latestByTab.get(record.tabId) === id) latestByTab.delete(record.tabId)
  }

  function evict(activeTabId: string): void {
    for (const [id, record] of records) {
      if (isExpired(record)) drop(id)
    }
    while (records.size > maxRecords) {
      let oldest: SnapshotRecord | null = null
      for (const record of records.values()) {
        if (record.tabId === activeTabId) continue
        if (!oldest || record.lastAccessAt < oldest.lastAccessAt) oldest = record
      }
      if (!oldest) break
      drop(oldest.id)
    }
  }

  function create(input: { tabId: string; documentEpoch: number; payload: SnapshotIndexPayload }): SnapshotRecord {
    evict(input.tabId)
    snapshotSeq += 1
    const id = `snap-${Date.now().toString(36)}-${snapshotSeq.toString(36)}`
    const previousId = latestByTab.get(input.tabId)
    if (previousId) {
      const previous = records.get(previousId)
      if (previous) previous.latest = false
    }
    const byRef = new Map<string, SnapshotRecord['nodes'][number]>()
    for (const node of input.payload.nodes) {
      if (node.ref) byRef.set(node.ref, node)
    }
    const record: SnapshotRecord = {
      id,
      tabId: input.tabId,
      documentEpoch: input.documentEpoch,
      pageUrl: input.payload.url,
      title: input.payload.title,
      totalNodes: input.payload.totalNodes,
      scannedNodes: input.payload.scannedNodes,
      indexedNodes: input.payload.indexedNodes,
      captureTruncated: input.payload.captureTruncated,
      unindexedInteractive: input.payload.unindexedInteractive ?? 0,
      unindexedInteractiveSamples: input.payload.unindexedInteractiveSamples ?? [],
      createdAt: now(),
      lastAccessAt: now(),
      nodes: input.payload.nodes,
      byRef,
      latest: true,
    }
    records.set(id, record)
    latestByTab.set(input.tabId, id)
    evict(input.tabId)
    return record
  }

  function get(id: string): SnapshotRecord | null {
    const record = records.get(id)
    if (!record) return null
    if (isExpired(record)) {
      drop(id)
      return null
    }
    record.lastAccessAt = now()
    return record
  }

  function latest(tabId: string): SnapshotRecord | null {
    const id = latestByTab.get(tabId)
    return id ? get(id) : null
  }

  function dropTab(tabId: string): void {
    for (const [id, record] of records) {
      if (record.tabId === tabId) drop(id)
    }
  }

  function clear(): void {
    records.clear()
    latestByTab.clear()
  }

  return { create, get, latest, dropTab, clear }
}

export type SnapshotStore = ReturnType<typeof createSnapshotStore>
