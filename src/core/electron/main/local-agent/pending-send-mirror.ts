/**
 * 主进程侧的「待发送队列」镜像（只读）。
 *
 * 桌面在运行中再发消息时，消息先落在渲染进程的待发送队列（输入卡上方那张卡），
 * 这一份从来没进过主进程的 run 队列——手机上因此看不到「这个会话排着几条」。
 * 这里把各窗口上报的快照按窗口聚合起来，只用于展示与下发手机，不参与任何调度：
 * 不写盘、不建 run、不改队列顺序，窗口关掉即清。
 */

export type PendingSendEntry = {
  projectId: string
  threadId: string
  /** 该会话在这个窗口里待发送的条数。 */
  count: number
}

const KEY_SEPARATOR = '\u0000'

function keyOf(projectId: string, threadId: string): string {
  return `${projectId}${KEY_SEPARATOR}${threadId}`
}

function parseKey(key: string): { projectId: string; threadId: string } {
  const index = key.indexOf(KEY_SEPARATOR)
  return { projectId: key.slice(0, index), threadId: key.slice(index + 1) }
}

export class PendingSendMirror {
  /** senderId（Electron webContents.id）→ 该窗口上报的会话条数。 */
  private readonly bySender = new Map<number, Map<string, PendingSendEntry>>()

  /**
   * 整份替换某个窗口的快照，返回「聚合结果真正变了」的会话（count 为 0 表示已清空）。
   * 只回报变化的会话：手机端据此增量更新，不必整表刷新。
   */
  setSnapshot(senderId: number, entries: readonly PendingSendEntry[]): PendingSendEntry[] {
    const next = new Map<string, PendingSendEntry>()
    for (const entry of entries) {
      if (!entry || !entry.projectId || !entry.threadId) continue
      if (typeof entry.projectId !== 'string' || typeof entry.threadId !== 'string') continue
      if (!Number.isFinite(entry.count) || entry.count <= 0) continue
      next.set(keyOf(entry.projectId, entry.threadId), { projectId: entry.projectId, threadId: entry.threadId, count: Math.trunc(entry.count) })
    }
    return this.replace(senderId, next)
  }

  /** 窗口销毁：把它那一份整份摘掉。 */
  clear(senderId: number): PendingSendEntry[] {
    return this.replace(senderId, new Map())
  }

  /** 某会话在所有窗口里的待发送总数。 */
  countOf(projectId: string, threadId: string): number {
    const key = keyOf(projectId, threadId)
    let total = 0
    for (const snapshot of this.bySender.values()) total += snapshot.get(key)?.count ?? 0
    return total
  }

  /** 当前有上报的窗口数：仅用于诊断与测试。 */
  get senderCount(): number {
    return this.bySender.size
  }

  private replace(senderId: number, next: Map<string, PendingSendEntry>): PendingSendEntry[] {
    const before = this.totals()
    if (next.size === 0) this.bySender.delete(senderId)
    else this.bySender.set(senderId, next)
    const after = this.totals()

    const changed: PendingSendEntry[] = []
    for (const [key, count] of after) {
      if (before.get(key) === count) continue
      changed.push({ ...parseKey(key), count })
    }
    for (const [key, count] of before) {
      if (after.has(key)) continue
      changed.push({ ...parseKey(key), count: 0 })
    }
    return changed
  }

  private totals(): Map<string, number> {
    const totals = new Map<string, number>()
    for (const snapshot of this.bySender.values()) {
      for (const [key, entry] of snapshot) totals.set(key, (totals.get(key) ?? 0) + entry.count)
    }
    return totals
  }
}

/** 进程内单例：IPC 层写入、远程网关与线程聚合读取。 */
export const pendingSendMirror = new PendingSendMirror()

export function reportPendingSendSnapshot(senderId: number, entries: readonly PendingSendEntry[]): PendingSendEntry[] {
  return pendingSendMirror.setSnapshot(senderId, entries)
}

export function clearPendingSendSnapshot(senderId: number): PendingSendEntry[] {
  return pendingSendMirror.clear(senderId)
}

export function pendingSendCountOf(projectId: string, threadId: string): number {
  return pendingSendMirror.countOf(projectId, threadId)
}
