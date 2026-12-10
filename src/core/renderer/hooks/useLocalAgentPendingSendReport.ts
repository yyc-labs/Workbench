import { useEffect } from 'react'
import type { LocalAgentPendingSendEntry } from '../../shared/localAgent/types'
import { useAppStore } from '../stores/appStore'

/** 合并窗口抖动：连排队时不要每条都往主进程送一次。 */
const REPORT_DELAY_MS = 300

/** 待发送队列 → 按会话聚合的条数（同一会话多条只报一个数）。 */
export function pendingSendEntriesOf(pendingByThread: Record<string, ReadonlyArray<{ projectId: string; threadId: string }>>): LocalAgentPendingSendEntry[] {
  const counts = new Map<string, LocalAgentPendingSendEntry>()
  for (const items of Object.values(pendingByThread)) {
    for (const item of items) {
      if (!item.projectId || !item.threadId) continue
      const key = `${item.projectId}\u0000${item.threadId}`
      const existing = counts.get(key)
      if (existing) existing.count += 1
      else counts.set(key, { projectId: item.projectId, threadId: item.threadId, count: 1 })
    }
  }
  return [...counts.values()]
}

/**
 * 把本窗口的待发送队列（运行中再发、还压在输入卡上方那几条）报给主进程。
 *
 * 只做展示：主进程按窗口聚合后下发手机，手机上只读，不参与任何调度，也不改电脑上的队列语义。
 * 空快照也照发——窗口重载后要用它把上一份残留清掉。
 */
export function useLocalAgentPendingSendReport(): void {
  const pendingMessages = useAppStore((s) => s.localAgentPendingMessages)

  useEffect(() => {
    const snapshot = pendingSendEntriesOf(pendingMessages)
    const timer = window.setTimeout(() => {
      void window.electronAPI.reportLocalAgentPendingSendQueue(snapshot).catch(() => undefined)
    }, REPORT_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [pendingMessages])
}
