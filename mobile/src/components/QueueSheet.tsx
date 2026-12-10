import { useEffect } from 'react'
import { useAppStore } from '../state/appStore'
import { LayersIcon } from './icons'
import { Sheet } from './Sheet'

/**
 * 发送队列：手机在运行中再发消息会进电脑端的排队（见 25 §「运行中发送」）。
 * `title` 是电脑端用那条 prompt 生成的一行标题，手机据此直接看到「排的是哪句话」；
 * 动作只有两个既有能力——撤回排队项、挪到队首；不改会话内容、不删任何数据。
 */
export function QueueSheet({ open, projectId, threadId, onClose }: { open: boolean; projectId: string; threadId?: string; onClose: () => void }) {
  const items = useAppStore((state) => state.queueByProject[projectId] ?? [])
  const threads = useAppStore((state) => state.threads)
  const status = useAppStore((state) => state.status)
  const actions = useAppStore((state) => state.actions)

  useEffect(() => {
    if (open && status.status === 'ready') void actions.loadQueue(projectId)
  }, [actions, open, projectId, status.status])

  const titleOf = (itemThreadId?: string | null) => {
    if (!itemThreadId) return '未知会话'
    const thread = threads.find((item) => item.projectId === projectId && item.id === itemThreadId)
    return thread?.title || itemThreadId.slice(0, 8)
  }

  return (
    <Sheet open={open} title="发送队列" onClose={onClose}>
      <div className="stack">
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
                  {index > 0 ? (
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
          <LayersIcon size={12} /> 队列在电脑上执行：撤回只是把还没开始的那一条从队列里拿掉，已经跑完的轮次不受影响；关掉手机也不会丢。
        </p>
      </div>
    </Sheet>
  )
}
