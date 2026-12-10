import { useEffect } from 'react'
import { useAppStore } from '../state/appStore'

/**
 * 全局提示文案：store 里存的是错误码/事件码，这里统一转成用户能读懂的一句话。
 * 「更早的消息需连接电脑查看」这类说明已下线：它只在已连接时触发，说反了。
 */
const NOTICE_TEXT: Record<string, string> = {
  PERMISSION_DENIED: '当前设备缺少所需权限，请在电脑上调整。',
  EVENT_BUFFER_MISSED: '网络恢复后已重新拉取快照。',
  HOST_KEY_ROTATION_ANNOUNCED: '电脑公告了新密钥，将在宽限期后切换。',
  PULL_FAILED: '拉取会话失败，请检查与电脑的连接。',
  OFFLINE_PULL: '未连接电脑，无法拉取会话正文。',
  OFFLINE_REFRESH: '未连接电脑，这次没同步任何内容。',
  RESTORE_FAILED: '恢复会话失败，请稍后重试。',
  // 之前这两个码直接以原文上屏了，补上文案。
  send_failed: '消息没发出去，请检查与电脑的连接。',
  approval_failed: '审批结果没提交成功，请重试。',
  RENAME_FAILED: '重命名没成功，请检查与电脑的连接。',
  QUEUE_ACTION_FAILED: '队列操作没生效，请刷新后重试。',
  // 「立即发送」走的是既有的 steer + 撤回两条通道，失败分三种：没正文、没有正在跑的轮次、这一轮不收插话。
  QUEUE_SEND_NOW_UNAVAILABLE: '这条排队消息的正文没拿到，已留在队列里等待。',
  QUEUE_SEND_NOW_NO_RUN: '当前会话没有正在跑的轮次，这条仍在队列里等待。',
  QUEUE_SEND_NOW_REJECTED: '这一轮正在收尾，没能插进去，排队项仍在队列里。',
  OFFLINE_RENAME: '未连接电脑，无法重命名会话。',
}

/**
 * 提示条的存活与文案：浮层与内嵌两种呈现共用，避免两处各自维护定时器与文案表。
 * 自动收起只负责清掉状态，不阻塞任何交互。
 */
export function useNotice(): { text: string | null; dismiss: () => void } {
  const notice = useAppStore((state) => state.notice)
  const dismiss = useAppStore((state) => state.actions.clearNotice)

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => dismiss(), 4000)
    return () => window.clearTimeout(timer)
  }, [dismiss, notice])

  return { text: notice ? (NOTICE_TEXT[notice] ?? notice) : null, dismiss }
}

/**
 * 连接不可用时的说明：原先会话页、会话列表、审批页、文件页各自内嵌一条离线横幅，
 * 措辞和位置都不一样，还把页头往下挤。现在统一交给右上角浮层，文案只留这一份。
 * `key` 用来认出「同一次断开」：用户手动关掉后不重复浮出，连接状态一变就重新提醒。
 */
export function useConnectionNotice(): { key: string; text: string } | null {
  const status = useAppStore((state) => state.status)
  const active = status.status === 'ready' || status.status === 'connecting' || status.status === 'authenticating'
  if (active) return null
  const key = `${status.status}|${status.errorCode ?? ''}|${status.message ?? ''}`
  // 文案压到一行：右上角浮层盖住页头右侧按钮的宽度越少越好，原因仍在能说清的前提下尽量短。
  const text = status.status === 'error' ? `连接失败：${status.message || '原因未知'}` : '未连接电脑 · 显示本地缓存'
  return { key, text }
}

/** 提示条本体（纯展示）：调用方决定它挂在浮层里还是页面内嵌。 */
export function NoticeBanner({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div className="banner info notice-banner" role="status">
      <span className="notice-text">{text}</span>
      <button type="button" className="link" onClick={onDismiss}>
        知道了
      </button>
    </div>
  )
}
