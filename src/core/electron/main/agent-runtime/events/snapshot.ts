/**
 * 事件快照压缩与磁盘预算策略（docs/reference/agent-runtime-architecture.md §6.4）。
 *
 * 纯函数：Event Store 负责实际读写，Session Manager 负责把压缩后的快照传回去。
 * 磁盘回收顺序：已归档、最久未用；活动会话与未完成 Turn 永不回收。
 */
import type { AgentSessionRef } from '../../../../shared/agentRuntime/types'

export interface SnapshotPolicy {
  /** 单会话事件条数阈值，默认 20k */
  maxEvents: number
  /** 单会话事件日志字节阈值，默认 50MB */
  maxBytes: number
  /** 全局磁盘预算，默认 512MB */
  diskBudgetBytes: number
}

export const DEFAULT_SNAPSHOT_POLICY: SnapshotPolicy = {
  maxEvents: 20_000,
  maxBytes: 50 * 1024 * 1024,
  diskBudgetBytes: 512 * 1024 * 1024,
}

export function shouldCompact(stats: { events: number; bytes: number }, policy: SnapshotPolicy = DEFAULT_SNAPSHOT_POLICY): boolean {
  return stats.events > policy.maxEvents || stats.bytes > policy.maxBytes
}

export interface DiskUsageEntry {
  sessionRef: AgentSessionRef
  bytes: number
  archived: boolean
  lastUsedAt: number
  /** 活动会话或未完成 Turn：永不回收 */
  active: boolean
}

/** 返回需要回收的会话，按「已归档、最久未用」顺序，直到回到预算内。 */
export function planDiskEviction(entries: readonly DiskUsageEntry[], policy: SnapshotPolicy = DEFAULT_SNAPSHOT_POLICY): AgentSessionRef[] {
  let total = entries.reduce((sum, entry) => sum + Math.max(0, entry.bytes), 0)
  if (total <= policy.diskBudgetBytes) return []
  const candidates = entries.filter((entry) => !entry.active && entry.archived).sort((left, right) => left.lastUsedAt - right.lastUsedAt)
  const evicted: AgentSessionRef[] = []
  for (const entry of candidates) {
    if (total <= policy.diskBudgetBytes) break
    evicted.push(entry.sessionRef)
    total -= Math.max(0, entry.bytes)
  }
  return evicted
}
