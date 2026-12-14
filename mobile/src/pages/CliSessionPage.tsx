import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Conversation } from '../components/Conversation'
import { ArrowLeftIcon, RefreshIcon, SendIcon } from '../components/icons'
import { type ChatMessage, type CliMessageView, type ToolView, useAppStore } from '../state/appStore'

/** CLI 的只读工具状态 → 对话页 ToolView 状态。 */
function toToolView(tool: NonNullable<CliMessageView['tool']>): ToolView {
  const status = tool.status === 'failed' ? 'failed' : tool.status === 'running' ? 'running' : 'success'
  return {
    name: tool.name || 'tool',
    status,
    summary: tool.result,
    detail: tool.detail,
  }
}

/** CLI 消息 → 对话页消息：字段对齐后直接复用 Conversation，卡片风格与聊天页一致。 */
function toChatMessage(message: CliMessageView): ChatMessage {
  const role = message.role === 'user' || message.role === 'assistant' || message.role === 'tool' || message.role === 'system' ? message.role : 'assistant'
  return {
    id: message.id,
    runId: '',
    role,
    content: message.content,
    reasoning: message.reasoning ?? null,
    tool: message.tool ? toToolView(message.tool) : null,
    createdAt: message.at,
  }
}

/** 距离顶部多少像素开始加载更早一页。 */
const LOAD_EARLIER_THRESHOLD = 48

export function CliSessionPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>()
  const navigate = useNavigate()
  const messages = useAppStore((state) => state.cliMessagesBySession[sessionId] ?? [])
  const sessions = useAppStore((state) => state.cliSessions)
  const historyState = useAppStore((state) => state.cliHistoryState[sessionId])
  const loadHistory = useAppStore((state) => state.actions.loadCliSessionHistory)
  const loadPage = useAppStore((state) => state.actions.loadCliSessionHistoryPage)
  const subscribeCliSession = useAppStore((state) => state.actions.subscribeCliSession)
  const unsubscribeCliSession = useAppStore((state) => state.actions.unsubscribeCliSession)
  const session = sessions.find((s) => s.sessionId === sessionId)

  const scrollRef = useRef<HTMLDivElement | null>(null)
  /** 加载更早一页前的 scrollHeight，加载后据此把 scrollTop 补回去，视觉不跳。 */
  const heightBeforeLoadRef = useRef<number | null>(null)
  const loadingRef = useRef(false)
  /** 每个会话只在正文首次到达时滚到底一次；翻早页插入消息不能把用户从原位置拽走。 */
  const initialScrollRef = useRef<string | null>(null)

  // 先订阅再拉历史（subscribe 内部会拉一次）；离开页面退订，桌面端据此停止对该会话的扇出。
  useEffect(() => {
    if (!sessionId) return
    void subscribeCliSession(sessionId)
    return () => {
      void unsubscribeCliSession(sessionId)
    }
  }, [sessionId, subscribeCliSession, unsubscribeCliSession])

  const chatMessages = useMemo(() => messages.map(toChatMessage), [messages])

  // 打开会话时先停在最新一条，和会话对话页的观感一致。
  useEffect(() => {
    if (!messages.length || initialScrollRef.current === sessionId) return
    initialScrollRef.current = sessionId
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [sessionId, messages.length])

  const onScroll = useCallback(() => {
    const el = scrollRef.current
    if (!el || !sessionId || loadingRef.current) return
    if (!historyState?.hasMore) return
    // 只在接近顶部时加载；消息插入后由 useLayoutEffect 恢复滚动位置，不会反复触发。
    if (el.scrollTop <= LOAD_EARLIER_THRESHOLD) {
      loadingRef.current = true
      heightBeforeLoadRef.current = el.scrollHeight
      void loadPage(sessionId).finally(() => {
        loadingRef.current = false
      })
    }
  }, [sessionId, historyState?.hasMore, loadPage])

  // 更早一页插入后，把滚动位置加上新增的高度，用户仍停在原来的那条消息。
  useLayoutEffect(() => {
    const el = scrollRef.current
    const before = heightBeforeLoadRef.current
    if (el && before !== null) {
      el.scrollTop = el.scrollHeight - before + el.scrollTop
    }
    heightBeforeLoadRef.current = null
  }, [messages.length])

  return (
    <div className="chat-screen">
      <div className="chat-head">
        <button type="button" className="icon-btn" aria-label="返回" onClick={() => navigate('/cli')}>
          <ArrowLeftIcon size={18} />
        </button>
        <div className="titles">
          <b>{session?.title || 'CLI 会话'}</b>
          <span>
            {session?.agentKind ?? 'CLI'} · {session?.messageCount ?? messages.length} 条消息 · 只读
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="刷新" onClick={() => void loadHistory(sessionId)}>
          <RefreshIcon size={16} />
        </button>
      </div>

      <div className="chat-scroll cli-chat-scroll" ref={scrollRef} onScroll={onScroll}>
        {historyState?.loading ? <div className="day">加载更早的消息…</div> : null}
        {historyState && !historyState.hasMore && messages.length > 0 ? <div className="day">没有更早的消息了（仅显示最近 7 天）</div> : null}
        <Conversation messages={chatMessages} deltas={{}} activeRunId={null} onOpenFile={() => undefined} />
      </div>

      {/* 和会话对话页同款输入框；CLI 会话只读，输入框与发送按钮都禁用。 */}
      <div className="composer">
        <div className="composer-card">
          <div className="field">
            <textarea rows={1} placeholder="只读会话，不能发送消息" value="" disabled readOnly />
            <button type="button" className="send" aria-label="只读，不能发送" disabled>
              <SendIcon size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
