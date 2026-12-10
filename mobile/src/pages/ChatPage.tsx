import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ApprovalCard } from '../components/ApprovalCard'
import { Conversation } from '../components/Conversation'
import { ArrowLeftIcon, ChevronDownIcon, CpuIcon, LayersIcon, MoreIcon, RefreshIcon, SendIcon, StopIcon } from '../components/icons'
import { ModelSheet, resolveModelLabel } from '../components/ModelSheet'
import { NoticeBanner, useNotice } from '../components/NoticeBanner'
import { QueueSheet } from '../components/QueueSheet'
import { RenameThreadSheet } from '../components/RenameThreadSheet'
import { StopRunSheet } from '../components/StopRunSheet'
import { Sheet } from '../components/Sheet'
import { formatSpend, isActiveStatus, statusLabel } from '../lib/format'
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
  const notice = useNotice()
  const models = useAppStore((state) => state.models)
  const modelsLoaded = useAppStore((state) => state.modelsLoaded)
  const selectedModelId = useAppStore((state) => state.selectedModelId)
  const activeModelId = useAppStore((state) => state.activeModelId)
  const queueItems = useAppStore((state) => state.queueByProject[projectId] ?? [])
  const compressText = useAppStore((state) => state.compressByThread[threadId] ?? '')

  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 贴底才跟随新内容；用户往上翻（例如展开某条思考）时不再被自动拉回底部。
  const stickToBottomRef = useRef(true)

  const thread = threads.find((item) => item.projectId === projectId && item.id === threadId)
  const project = projects.find((item) => item.id === projectId)
  // 本会话累计花费：电脑端按模型单价与忙时/闲时算好后下发，手机只负责展示。
  const spendLabel = formatSpend(thread?.spend)

  // 未连接时 openThread 只回放本地缓存；连上后 status 变化会再触发一次按需拉取。
  useEffect(() => {
    void actions.openThread(projectId, threadId).catch(() => undefined)
  }, [actions, projectId, status.status, threadId])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const handleScroll = () => {
      stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120
    }
    element.addEventListener('scroll', handleScroll, { passive: true })
    return () => element.removeEventListener('scroll', handleScroll)
  }, [])

  const threadRunIds = useMemo(() => {
    const ids = new Set(messages.map((message) => message.runId))
    for (const [runId, mappedThread] of Object.entries(runThread)) {
      if (mappedThread === threadId) ids.add(runId)
    }
    return ids
  }, [messages, runThread, threadId])

  /**
   * 只把本会话的流式增量交给对话正文：手机同时间可能还在旁观别的会话（用户在别的页面），
   * 那些 delta 属于别的 runId，不能拼进当前窗口。
   */
  const threadDeltas = useMemo(() => {
    const entries = Object.entries(deltas)
    const scoped = entries.filter(([, delta]) => threadRunIds.has(delta.runId))
    return scoped.length === entries.length ? deltas : Object.fromEntries(scoped)
  }, [deltas, threadRunIds])

  // 依赖流式文本长度而不是 deltas 对象本身：store 每次更新都会换新对象，否则会反复把页面拉到底。
  const streamedLength = useMemo(() => Object.values(threadDeltas).reduce((sum, delta) => sum + delta.content.length + (delta.reasoning?.length ?? 0), 0), [threadDeltas])

  useEffect(() => {
    const element = scrollRef.current
    if (!element || !stickToBottomRef.current) return
    element.scrollTo({ top: element.scrollHeight })
  }, [messages.length, streamedLength, approvals.length])

  const threadApprovals = approvals.filter((approval) => approval.context?.threadId === threadId || (approval.context?.runId ? threadRunIds.has(approval.context.runId) : false))

  const running = isActiveStatus(thread?.status) || Boolean(activeRunId)
  const offline = status.status !== 'ready'
  const hasNoticeRow = offline || Boolean(notice.text)

  // 运行已经结束（或被别处停掉）时收起确认面板，避免对着一个已完成的运行点「停止」。
  useEffect(() => {
    if (!running) setConfirmStop(false)
  }, [running])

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

  /** 正文里的项目内相对链接落到文件页预览（`?path=` 直链进来就停在那个文件上）。 */
  const openProjectFile = useCallback(
    (path: string) => {
      navigate(`/files/${projectId}?path=${encodeURIComponent(path)}`)
    },
    [navigate, projectId],
  )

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
            {spendLabel ? ` · ${spendLabel}` : ''}
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="更多" onClick={() => setMoreOpen(true)}>
          <MoreIcon size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="刷新" onClick={() => void actions.openThread(projectId, threadId)}>
          <RefreshIcon size={16} />
        </button>
      </div>

      {/* 提示与离线说明内嵌在页头下方：不再浮在输入区上方，避免压住「停止」按钮。 */}
      {hasNoticeRow ? (
        <div className="chat-notices">
          {offline ? <div className="banner warn">未连接电脑，显示的是本地缓存。</div> : null}
          {notice.text ? <NoticeBanner text={notice.text} onDismiss={notice.dismiss} /> : null}
        </div>
      ) : null}

      <div className="chat-scroll" ref={scrollRef}>
        {messages.length > 0 ? <div className="day">今天</div> : null}
        <Conversation messages={messages} deltas={threadDeltas} activeRunId={activeRunId} onOpenFile={openProjectFile} />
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
        {/* 运行状态与输入合成一张卡：状态行在上、输入行在下，停止只出现在状态行里，
            不再和发送按钮挤同一个热区，也不会被通知浮层压住。 */}
        <div className="composer-card">
          {running ? (
            <div className="run-strip">
              <span className="dot dot-run pulse" />
              <span>正在运行</span>
              <button type="button" className="stop-pill" aria-label="停止本次运行" onClick={() => setConfirmStop(true)}>
                <StopIcon size={12} />
                停止
              </button>
            </div>
          ) : null}
          {compressText ? (
            <div className="run-strip">
              <span className="dot dot-run pulse" />
              <span className="compress-strip-text">正在压缩上下文{compressText ? ` · ${compressText.split('\n')[0]}` : ''}</span>
            </div>
          ) : null}
          {modelsLoaded || queueItems.length > 0 ? (
            <div className="composer-meta">
              <button type="button" className="model-chip" onClick={() => setModelOpen(true)}>
                <CpuIcon size={13} />
                <span className="model-chip-label">{resolveModelLabel(models, selectedModelId, activeModelId)}</span>
                <ChevronDownIcon size={12} />
              </button>
              {queueItems.length > 0 ? (
                <button type="button" className="chip chip-soft" onClick={() => setQueueOpen(true)}>
                  <LayersIcon size={12} />
                  队列 {queueItems.length}
                </button>
              ) : null}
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
            <button type="button" className="send" aria-label={running ? '插话补充' : '发送'} disabled={!input.trim() || busy} onClick={() => void send()}>
              <SendIcon size={16} />
            </button>
          </div>
        </div>
      </div>

      <StopRunSheet open={confirmStop} onClose={() => setConfirmStop(false)} onConfirm={() => void stop()} />

      {/* 头部“更多”：重命名 / 模型 / 队列都在这里，不往页头塞四个图标。 */}
      <Sheet open={moreOpen} title="会话操作" onClose={() => setMoreOpen(false)}>
        <div className="stack">
          <button
            type="button"
            className="card sec-card"
            onClick={() => {
              setMoreOpen(false)
              setRenameOpen(true)
            }}
          >
            <div className="host-main" style={{ textAlign: 'left' }}>
              <b>重命名标题</b>
              <span>{thread?.title || '当前标题为空'}</span>
            </div>
          </button>
          <button
            type="button"
            className="card sec-card"
            onClick={() => {
              setMoreOpen(false)
              setModelOpen(true)
            }}
          >
            <div className="host-main" style={{ textAlign: 'left' }}>
              <b>模型</b>
              <span>{resolveModelLabel(models, selectedModelId, activeModelId)}</span>
            </div>
          </button>
          <button
            type="button"
            className="card sec-card"
            onClick={() => {
              setMoreOpen(false)
              setQueueOpen(true)
            }}
          >
            <div className="host-main" style={{ textAlign: 'left' }}>
              <b>发送队列</b>
              <span>{queueItems.length > 0 ? `排队 ${queueItems.length} 条` : '当前没有排队'}</span>
            </div>
          </button>
        </div>
      </Sheet>

      <RenameThreadSheet open={renameOpen} initial={thread?.title ?? ''} onClose={() => setRenameOpen(false)} onSubmit={(title) => actions.renameThread(projectId, threadId, title)} />
      <ModelSheet open={modelOpen} onClose={() => setModelOpen(false)} />
      <QueueSheet open={queueOpen} projectId={projectId} onClose={() => setQueueOpen(false)} />
    </div>
  )
}
