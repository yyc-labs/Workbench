import { useEffect, useState } from 'react'
import { type QueueItem, useAppStore } from '../state/appStore'
import { LayersIcon } from './icons'
import { Sheet } from './Sheet'

/**
 * 发送队列：手机在运行中再发消息会进电脑端的排队（见 25 §「运行中发送」）。
 * `title` 是电脑端用那条 prompt 生成的一行标题，手机据此直接看到「排的是哪句话」；
 * 三个动作全部是既有能力：撤回排队项、挪到队首、「立即发送」（= 用 `agent.steer` 插进本会话正在跑的那一轮，
 * 受理后再撤回排队项，与桌面输入卡里的「立即发送」同一个动作）。不改会话内容、不删任何数据。
 */
export function QueueSheet({ open, projectId, threadId, onClose }: { open: boolean; projectId: string; threadId?: string; onClose: () => void }) {
  const items = useAppStore((state) => state.queueByProject[projectId] ?? [])
  const threads = useAppStore((state) => state.threads)
  const status = useAppStore((state) => state.status)
  const scopes = useAppStore((state) => state.scopes)
  const activeRunByThread = useAppStore((state) => state.activeRunByThread)
  const actions = useAppStore((state) => state.actions)
  /** 正在提交「立即发送」的那一条：只灰掉它自己的按钮，不把整张表锁住。 */
  const [pendingRunId, setPendingRunId] = useState<string | null>(null)

  useEffect(() => {
    if (open && status.status === 'ready') void actions.loadQueue(projectId)
  }, [actions, open, projectId, status.status])

  const titleOf = (itemThreadId?: string | null) => {
    if (!itemThreadId) return '未知会话'
    const thread = threads.find((item) => item.projectId === projectId && item.id === itemThreadId)
    return thread?.title || itemThreadId.slice(0, 8)
  }

  // 电脑窗口里待发送的那部分（不在电脑端队列里）：手机上只看得到条数。
  const desktopPending = threads.filter((item) => item.projectId === projectId).reduce((sum, item) => sum + (item.pendingSendCount ?? 0), 0)

  /**
   * 能否「立即发送」：这条得带着正文（电脑端裁掉就没入口）、设备得同时有插话与撤回权
   * （`agent:send` + `agent:cancel`，否则插进去也撤不回排队项），且它所属会话此刻真有一轮在跑。
   * 活跃 run 只认 `activeRunByThread`（排队项本身不是活跃 run）；判断不准时电脑端会拒，手机只负责不误导。
   */
  const hasSendNowScopes = scopes.includes('agent:send') && scopes.includes('agent:cancel')
  const canSendNow = (item: QueueItem) => hasSendNowScopes && Boolean(item.prompt?.trim()) && Boolean(item.threadId && activeRunByThread[item.threadId])

  const sendNow = async (runId: string) => {
    setPendingRunId(runId)
    try {
      await actions.sendQueuedNow(projectId, runId)
    } finally {
      setPendingRunId(null)
    }
  }

  return (
    <Sheet open={open} title="发送队列" onClose={onClose}>
      <div className="stack">
        {/* 电脑窗口里待发送的那部分不在电脑端队列里，手机上也动不了：只报个总数，处理回电脑上。 */}
        {desktopPending > 0 ? <p className="tiny-note">另有 {desktopPending} 条在电脑窗口里待发送，只能在电脑上处理。</p> : null}
        {status.status !== 'ready' ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            未连接电脑，看不到排队情况。
          </div>
        ) : items.length === 0 ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            队列是空的。运行中再发消息会先排在这里。
          </div>
        ) : (
          items.map((item, index) => {
            const inThisThread = Boolean(threadId) && item.threadId === threadId
            return (
              <div key={item.runId} className="queue-row">
                <span className="queue-index">{index + 1}</span>
                <div className="queue-main">
                  {/* 有电脑端给的一行标题就显示它，队列里一眼能看出排的是哪句话。 */}
                  <b>{item.title || titleOf(item.threadId)}</b>
                  <span>
                    {index === 0 ? '下一条就轮到它' : '等待中'}
                    {inThisThread ? ' · 当前会话' : ''}
                    {item.title ? ` · ${titleOf(item.threadId)}` : ''}
                  </span>
                </div>
                <div className="queue-actions">
                  {/* 会话正在跑时「提前」让位给「立即发送」：能当场插进去，就不用再调顺序。 */}
                  {canSendNow(item) ? (
                    <button type="button" className="btn btn-sm btn-send-now" disabled={pendingRunId === item.runId} onClick={() => void sendNow(item.runId)}>
                      立即发送
                    </button>
                  ) : index > 0 ? (
                    <button type="button" className="btn btn-sm btn-quiet" onClick={() => void actions.promoteQueueItem(projectId, item.runId)}>
                      提前
                    </button>
                  ) : null}
                  <button type="button" className="btn btn-sm btn-quiet btn-danger-text" onClick={() => void actions.removeQueueItem(projectId, item.runId)}>
                    撤回
                  </button>
                </div>
              </div>
            )
          })
        )}
        <p className="tiny-note">
          <LayersIcon size={12} /> 队列在电脑上执行：撤回只是把还没开始的那一条从队列里拿掉；「立即发送」是把它插进本会话正在跑的那一轮（与桌面同一个动作），已跑完的轮次不受影响；关掉手机也不会丢。
        </p>
      </div>
    </Sheet>
  )
}
