import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ApprovalCard } from '../components/ApprovalCard'
import { Conversation } from '../components/Conversation'
import { ArrowLeftIcon, RefreshIcon, SendIcon, StopIcon } from '../components/icons'
import { isActiveStatus, statusLabel } from '../lib/format'
import { useAppStore } from '../state/appStore'

export function ChatPage() {
  const navigate = useNavigate()
  const params = useParams<{ projectId: string; threadId: string }>()
  const projectId = params.projectId ?? ''
  const threadId = params.threadId ?? ''

  const status = useAppStore((state) => state.status)
  const threads = useAppStore((state) => state.threads)
  const projects = useAppStore((state) => state.projects)
  const messages = useAppStore((state) => state.messagesByThread[threadId] ?? [])
  const deltas = useAppStore((state) => state.deltas)
  const runThread = useAppStore((state) => state.runThread)
  const activeRunId = useAppStore((state) => state.activeRunByThread[threadId])
  const approvals = useAppStore((state) => state.approvals)
  const actions = useAppStore((state) => state.actions)

  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const thread = threads.find((item) => item.projectId === projectId && item.id === threadId)
  const project = projects.find((item) => item.id === projectId)

  // 未连接时 openThread 只回放本地缓存；连上后 status 变化会再触发一次按需拉取。
  useEffect(() => {
    void actions.openThread(projectId, threadId).catch(() => undefined)
  }, [actions, projectId, status.status, threadId])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTo({ top: element.scrollHeight })
  }, [messages.length, deltas, approvals.length])

  const threadRunIds = useMemo(() => {
    const ids = new Set(messages.map((message) => message.runId))
    for (const [runId, mappedThread] of Object.entries(runThread)) {
      if (mappedThread === threadId) ids.add(runId)
    }
    return ids
  }, [messages, runThread, threadId])

  const threadApprovals = approvals.filter((approval) => approval.context?.threadId === threadId || (approval.context?.runId ? threadRunIds.has(approval.context.runId) : false))

  const running = isActiveStatus(thread?.status) || Boolean(activeRunId)

  const send = async () => {
    const prompt = input.trim()
    if (!prompt) return
    setBusy(true)
    try {
      if (running && activeRunId) {
        const accepted = await actions.steer(projectId, activeRunId, prompt)
        if (accepted) setInput('')
      } else {
        const created = await actions.sendPrompt(projectId, threadId, prompt)
        if (created) setInput('')
      }
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    if (!activeRunId) return
    await actions.cancelRun(projectId, activeRunId)
  }

  return (
    <div className="chat-screen">
      <div className="chat-head">
        <button type="button" className="icon-btn" aria-label="返回" onClick={() => navigate(-1)}>
          <ArrowLeftIcon size={18} />
        </button>
        <div className="titles">
          <b>{thread?.title || '会话'}</b>
          <span>
            {project?.name ?? projectId.slice(0, 6)} · {statusLabel(thread?.status ?? '')}
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="刷新" onClick={() => void actions.openThread(projectId, threadId)}>
          <RefreshIcon size={16} />
        </button>
      </div>

      {status.status !== 'ready' ? (
        <div className="banner warn" style={{ margin: '4px 16px' }}>
          未连接电脑，显示的是本地缓存。
        </div>
      ) : null}

      <div className="chat-scroll" ref={scrollRef}>
        {messages.length > 0 ? <div className="day">今天</div> : null}
        <Conversation messages={messages} deltas={deltas} activeRunId={activeRunId} />
        {threadApprovals.map((approval) => (
          <ApprovalCard
            key={approval.id}
            approval={approval}
            onRespond={(id, approved, remember, answers, supplement) => {
              void actions.respondApproval(id, approved, remember, answers, supplement)
            }}
          />
        ))}
      </div>

      <div className="composer">
        {running ? (
          <div className="run-strip">
            <span className="dot dot-run pulse" />
            <span>正在运行</span>
            <button type="button" className="stop-link" onClick={() => void stop()}>
              <StopIcon size={12} />
              停止
            </button>
          </div>
        ) : null}
        <div className="field">
          <textarea
            rows={1}
            placeholder={running ? '运行中可插话补充要求…' : '发消息给 Agent…'}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send()
              }
            }}
          />
          {input.trim() ? (
            <button type="button" className="send" aria-label="发送" disabled={busy} onClick={() => void send()}>
              <SendIcon size={16} />
            </button>
          ) : running ? (
            <button type="button" className="send stop" aria-label="停止" onClick={() => void stop()}>
              <StopIcon size={16} />
            </button>
          ) : (
            <button type="button" className="send ghost" aria-label="发送" disabled>
              <SendIcon size={16} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
