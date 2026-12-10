import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AgentQueuedIndicator } from 'workbench-agent-ui'
import { ApprovalCard } from '../components/ApprovalCard'
import { PlanChip, PlanSheet } from '../components/AgentPlan'
import { Conversation } from '../components/Conversation'
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, CpuIcon, LockIcon, MoreIcon, RefreshIcon, SendIcon, StopIcon } from '../components/icons'
import { ModelSheet, resolveModelLabel } from '../components/ModelSheet'
import { PullToRefresh } from '../components/PullToRefresh'
import { QueueSheet } from '../components/QueueSheet'
import { RenameThreadSheet } from '../components/RenameThreadSheet'
import { StopRunSheet } from '../components/StopRunSheet'
import { Sheet } from '../components/Sheet'
import { formatSpend, isActiveStatus, statusLabel } from '../lib/format'
import { latestPlan, planProgress } from '../lib/agentPlan'
import { queueItemsOfOtherThreads, queueItemsOfThread } from '../lib/queueCounts'
import { useAppStore } from '../state/appStore'

/** 离底多少像素算「已经在最新一条上」：只给亚像素和滚动条舍入留位，不再当作「还算贴底」的宽限。 */
const AT_BOTTOM_GAP = 8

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
  const [planOpen, setPlanOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  // 运行中再发消息有两种待遇：默认排队（跟桌面一样进电脑端队列，本轮结束再开始），
  // 想立刻影响正在跑的这一轮就切到「插话」。
  const [sendMode, setSendMode] = useState<'queue' | 'steer'>('queue')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // 贴底才跟随新内容；用户往上一翻就让出，不再用「离底 120px 以内还算贴底」这种门槛去吞掉小幅上滚。
  const stickToBottomRef = useRef(true)
  // 同一份意图也进 state：工作过程折叠跑完要不要自动收起要读它，否则会把用户正在看的内容抽走。
  const [followBottom, setFollowBottom] = useState(true)
  /** 我们自己写进去的落点：滚动事件还停在这里（或更靠下），就不是用户的手。 */
  const writtenScrollTopRef = useRef(0)
  /** 改变「跟随底部」意图的唯一入口：ref（同步判定用）与渲染态一起翻转，值没变时不重渲染。 */
  const applyFollow = useCallback((next: boolean) => {
    if (stickToBottomRef.current === next) return
    stickToBottomRef.current = next
    setFollowBottom(next)
  }, [])
  /** 吸附开关：吸附中 → 解锁停住当前位置；已解锁 → 回到底部并重新吸附。 */
  const toggleFollow = useCallback(() => {
    const element = scrollRef.current
    if (stickToBottomRef.current) {
      applyFollow(false)
      return
    }
    applyFollow(true)
    if (!element) return
    element.scrollTop = element.scrollHeight
    writtenScrollTopRef.current = element.scrollTop
  }, [applyFollow])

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
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight
      // 真的在最新一条上（含内容变矮被夹到底）：重新跟着走。AT_BOTTOM_GAP 只给亚像素与舍入留位。
      if (distance <= AT_BOTTOM_GAP) {
        writtenScrollTopRef.current = element.scrollTop
        applyFollow(true)
        return
      }
      // 位置比我们自己写过的落点靠上 = 用户自己往上翻了：立刻交出跟随，不必等离开一大截。
      if (element.scrollTop < writtenScrollTopRef.current - 0.5) applyFollow(false)
    }
    // 手指一拖 / 滚轮一动就交还用户：等 scroll 事件送到时，下一段流式增量已经把位置写回底部了。
    // 只在真的离开底部时才让出：指尖放在消息上引起的微小位移不能把跟随关掉。
    const release = () => {
      if (element.scrollHeight - element.scrollTop - element.clientHeight > AT_BOTTOM_GAP) applyFollow(false)
    }
    element.addEventListener('scroll', handleScroll, { passive: true })
    element.addEventListener('touchmove', release, { passive: true })
    element.addEventListener('wheel', release, { passive: true })
    return () => {
      element.removeEventListener('scroll', handleScroll)
      element.removeEventListener('touchmove', release)
      element.removeEventListener('wheel', release)
    }
  }, [applyFollow])

  // 换会话就重新贴底：上一段会话里翻到半路的位置不该锁死新会话的跟随。
  useEffect(() => {
    applyFollow(true)
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    writtenScrollTopRef.current = element.scrollTop
  }, [applyFollow, threadId])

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
    element.scrollTop = element.scrollHeight
    // 记下这次的落点：写入后紧跟的 scroll 事件属于我们自己，不能被当成用户往上翻。
    writtenScrollTopRef.current = element.scrollTop
  }, [messages.length, streamedLength, approvals.length])

  const threadApprovals = approvals.filter((approval) => approval.context?.threadId === threadId || (approval.context?.runId ? threadRunIds.has(approval.context.runId) : false))

  const running = isActiveStatus(thread?.status) || Boolean(activeRunId)

  // 执行计划（`update_plan`）只从本会话消息里现算：离线回放缓存正文时也照样看得到。
  const plan = useMemo(() => latestPlan(messages), [messages])
  const planStats = useMemo(() => (plan ? planProgress(plan) : null), [plan])
  // 队列是项目级榜单，这里只拿「本会话排队的」，用来在输入卡上方列出还要等哪几条。
  const queuedForThread = useMemo(() => queueItemsOfThread(queueItems, threadId), [queueItems, threadId])
  // 别的会话的排队项不在当前对话里铺开，只折叠成一行入口：排队信息不跟到无关会话里。
  const queuedForOtherThreads = useMemo(() => queueItemsOfOtherThreads(queueItems, threadId), [queueItems, threadId])
  // 当前活跃 run 本身还在排队（还没被电脑端派发）：这时「停止」应该是撤回，而不是取消一个没开始的 run。
  const activeIsQueued = Boolean(activeRunId) && queueItems.some((item) => item.runId === activeRunId)
  /**
   * 本会话排着几条 = 电脑端队列里属于它的 + 电脑窗口里还没进队列的。
   * 后半部分不在 queueItems 里（那是主进程队列），只能从会话目录的 pendingSendCount 拿，
   * 否则电脑上排队时手机的大卡片永远是空的。
   */
  const desktopPendingQueued = thread?.pendingSendCount ?? 0
  const queuedInThread = queuedForThread.length + desktopPendingQueued
  // 输入卡上方只列「还在等」的排队项：活跃的那条已经由运行卡的「排队中 · 撤回」接管，不再重复列一遍。
  const waitingForThread = activeIsQueued ? queuedForThread.filter((item) => item.runId !== activeRunId) : queuedForThread

  // 运行已经结束（或被别处停掉）时收起确认面板，避免对着一个已完成的运行点「停止」。
  useEffect(() => {
    if (!running) setConfirmStop(false)
  }, [running])

  const send = async () => {
    const prompt = input.trim()
    if (!prompt) return
    setBusy(true)
    try {
      if (running) {
        // 排队发送走 agent.send：电脑端会把它放进自己的发送队列，本轮（或前面几条）结束后自动开始，
        // 关掉手机也不丢；插话才走 steer，只影响当前这一轮。
        if (sendMode === 'steer' && activeRunId) {
          const accepted = await actions.steer(projectId, activeRunId, prompt)
          if (accepted) setInput('')
        } else {
          const queued = await actions.sendPrompt(projectId, threadId, prompt, { queued: true })
          if (queued) setInput('')
        }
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
    // 排队项还没派发：`agent.cancel` 对它什么也停不掉，正确动作是从队列里撤回（与桌面的「撤回」同义）。
    if (activeIsQueued) {
      await actions.removeQueueItem(projectId, activeRunId)
      return
    }
    await actions.cancelRun(projectId, activeRunId)
  }

  /** 正文里的项目内相对链接落到文件页预览（`?path=` 直链进来就停在那个文件上）。 */
  const openProjectFile = useCallback(
    (path: string) => {
      navigate(`/files/${projectId}?path=${encodeURIComponent(path)}`)
    },
    [navigate, projectId],
  )

  /**
   * 下拉同步：先把会话/项目快照重拉一遍，再把本会话正文重新对齐一次。
   * 正文单独拉是因为「消息没同步上」才是用户真正会下拉的动机；
   * 离线时 syncNow 会当场提示，这里就不再白探一次本地缓存。
   */
  const refreshThread = useCallback(async () => {
    const synced = await actions.syncNow()
    if (synced) await actions.openThread(projectId, threadId).catch(() => undefined)
    return synced
  }, [actions, projectId, threadId])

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

      {/* 提示与离线说明都交给全局的右上角浮层，不再占用页头下方的布局高度。 */}
      <PullToRefresh className="chat-scroll" scrollRef={scrollRef} onRefresh={refreshThread}>
        {messages.length > 0 ? <div className="day">今天</div> : null}
        <Conversation messages={messages} deltas={threadDeltas} activeRunId={activeRunId} onOpenFile={openProjectFile} pinnedToBottom={followBottom} />
        {threadApprovals.map((approval) => (
          <ApprovalCard
            key={approval.id}
            approval={approval}
            onRespond={(id, approved, remember, answers, supplement) => {
              void actions.respondApproval(id, approved, remember, answers, supplement)
            }}
          />
        ))}
      </PullToRefresh>

      <div className="composer">
        {/* 输入卡上方的独立信息区：执行计划与本会话排队都在这里，和输入卡之间留出间距，
            卡里只保留「这一轮的状态 + 输入」。 */}
        {planStats || waitingForThread.length > 0 || queuedForOtherThreads.length > 0 ? (
          <div className="composer-above">
            {planStats ? <PlanChip progress={planStats} active={running} onOpen={() => setPlanOpen(true)} /> : null}
            {waitingForThread.length > 0 ? (
              <button type="button" className="queued-panel" onClick={() => setQueueOpen(true)}>
                <span className="queued-panel-head">
                  {/* 排队图标即「有排队消息」：本会话排了几条一眼可见。 */}
                  <AgentQueuedIndicator count={waitingForThread.length} size={12} title={`本会话有 ${waitingForThread.length} 条消息在排队`} />
                  <b>已排队 {waitingForThread.length} 条</b>
                  <span className="queued-panel-note">本轮结束后自动开始</span>
                </span>
                {/* 排的是哪句话要能直接看到：队列项带着电脑端用这条 prompt 生成的一行标题。 */}
                {waitingForThread.slice(0, 2).map((item, index) => (
                  <span key={item.runId} className="queued-panel-item">
                    <span className="queued-panel-index">{index + 1}</span>
                    <span className="queued-panel-text">{item.title || '排队中的消息'}</span>
                  </span>
                ))}
                {waitingForThread.length > 2 ? <span className="queued-panel-more">另有 {waitingForThread.length - 2} 条</span> : null}
              </button>
            ) : null}
            {queuedForOtherThreads.length > 0 ? (
              <button type="button" className="queued-other" onClick={() => setQueueOpen(true)} aria-label={`其他会话 ${queuedForOtherThreads.length} 条排队，点开看队列`}>
                <AgentQueuedIndicator count={queuedForOtherThreads.length} size={11} showCount />
                <span className="queued-other-text">其他会话 {queuedForOtherThreads.length} 条</span>
                <ChevronRightIcon size={12} />
              </button>
            ) : null}
          </div>
        ) : null}
        {/* 运行状态与输入合成一张卡：状态行在上、输入行在下，停止只出现在状态行里，
            不再和发送按钮挤同一个热区，也不会被通知浮层压住。 */}
        <div className="composer-card">
          {running ? (
            <div className="run-strip">
              <span className={activeIsQueued ? 'dot dot-warn' : 'dot dot-run pulse'} />
              <span>{activeIsQueued ? '排队中' : '正在运行'}</span>
              {/* 运行中的大卡片：本会话还有几条排着队（含电脑窗口里待发送的那部分）。 */}
              {queuedInThread > 0 ? <AgentQueuedIndicator count={queuedInThread} size={11} showCount title={`本会话排队 ${queuedInThread} 条${desktopPendingQueued > 0 ? `，其中 ${desktopPendingQueued} 条在电脑窗口待发送` : ''}`} /> : null}
              {/* 运行中发送方式：排队=进电脑端队列，插话=直接补充到当前这一轮。 */}
              <div className="seg-mode" role="group" aria-label="运行中的发送方式">
                <button type="button" className={sendMode === 'queue' ? 'on' : undefined} aria-pressed={sendMode === 'queue'} onClick={() => setSendMode('queue')}>
                  排队
                </button>
                <button type="button" className={sendMode === 'steer' ? 'on' : undefined} aria-pressed={sendMode === 'steer'} onClick={() => setSendMode('steer')}>
                  插话
                </button>
              </div>
              <button type="button" className="stop-pill" aria-label={activeIsQueued ? '从队列撤回' : '停止本次运行'} onClick={() => (activeIsQueued ? void stop() : setConfirmStop(true))}>
                <StopIcon size={12} />
                {activeIsQueued ? '撤回' : '停止'}
              </button>
            </div>
          ) : null}
          {compressText ? (
            <div className="run-strip">
              <span className="dot dot-run pulse" />
              <span className="compress-strip-text">正在压缩上下文{compressText ? ` · ${compressText.split('\n')[0]}` : ''}</span>
            </div>
          ) : null}
          {/* 模型入口在左、吸附开关在右：吸附中自动跟随新内容；向上翻会自动解锁，点一下回到底部。 */}
          <div className="composer-meta">
            {modelsLoaded ? (
              <button type="button" className="model-chip" onClick={() => setModelOpen(true)}>
                <CpuIcon size={13} />
                <span className="model-chip-label">{resolveModelLabel(models, selectedModelId, activeModelId)}</span>
                <ChevronDownIcon size={12} />
              </button>
            ) : null}
            <button type="button" className={`stick-chip${followBottom ? ' on' : ''}`} aria-pressed={followBottom} aria-label={followBottom ? '已吸附：新内容自动跟随，点按取消吸附' : '已取消吸附，点按回到底部并重新吸附'} onClick={toggleFollow}>
              {followBottom ? <LockIcon size={12} /> : <ChevronDownIcon size={12} />}
              <span>{followBottom ? '吸附' : '回到底部'}</span>
            </button>
          </div>
          <div className="field">
            <textarea
              rows={1}
              placeholder={running ? (sendMode === 'steer' ? '插话，立刻补到正在运行的一轮…' : '先排队，这一轮结束后自动开始…') : '发消息给 Agent…'}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  void send()
                }
              }}
            />
            <button type="button" className="send" aria-label={running ? (sendMode === 'steer' ? '插话补充' : '排队发送') : '发送'} disabled={!input.trim() || busy} onClick={() => void send()}>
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
      <QueueSheet open={queueOpen} projectId={projectId} threadId={threadId} onClose={() => setQueueOpen(false)} />
      <PlanSheet open={planOpen} plan={plan} active={running} onClose={() => setPlanOpen(false)} />
    </div>
  )
}
