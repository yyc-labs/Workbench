import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { NoticeBanner, useConnectionNotice, useNotice } from './NoticeBanner'
import { CloseIcon } from './icons'

/** 扫码/配对页通篇都在讲连接，再浮一条「未连接」只是噪音。 */
function hidesConnectionNotice(pathname: string): boolean {
  return pathname.startsWith('/connect') || pathname.startsWith('/pairing')
}

/**
 * 会话页的页头是固定高度的一行，右上角就摆着「更多 / 刷新」：浮层往下让出这一行高度，
 * 否则会在离线时一直盖着这两个按钮。其他页面的右上角是内容（不是固定页头），保持贴顶同一位置。
 */
function clearsChatHead(pathname: string): boolean {
  return pathname.startsWith('/chat/')
}

/**
 * 全局通知统一浮在右上角，`position: fixed`，不占任何页面的高度。
 * 旧实现列表页贴底、会话页内嵌在页头下方、离线说明又散在各页正文里，
 * 同一条提示会在上下两个位置跳，还会把正文和输入区推来推去。
 */
export function NoticeToast() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { text, dismiss } = useNotice()
  const connection = useConnectionNotice()
  // 一次断开只提醒一次：用户手动关掉后除非连接状态变了（key 变）才重新浮出来。
  const [dismissedKey, setDismissedKey] = useState('')
  const connectionNotice = hidesConnectionNotice(pathname) || connection?.key === dismissedKey ? null : connection

  return (
    <div className={`notice-toast${clearsChatHead(pathname) ? ' notice-toast-below-head' : ''}`}>
      {connectionNotice ? (
        <div className="banner warn notice-banner" role="status">
          <span className="notice-text">{connectionNotice.text}</span>
          <button type="button" className="link" onClick={() => navigate('/connect')}>
            重新连接
          </button>
          <button type="button" className="notice-close" aria-label="关闭提示" onClick={() => setDismissedKey(connectionNotice.key)}>
            <CloseIcon size={12} />
          </button>
        </div>
      ) : null}
      {text ? <NoticeBanner text={text} onDismiss={dismiss} /> : null}
    </div>
  )
}
