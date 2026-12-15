import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { AgentSessionRef } from 'workbench-agent-runtime'
import { derivePrimaryAction, deriveQueuedTurnActions, sessionRefKey } from 'workbench-agent-runtime'
import { PlanChip, PlanSheet } from '../components/AgentPlan'
import { ApprovalCard } from '../components/ApprovalCard'
import { Conversation } from '../components/Conversation'
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, CpuIcon, LayersIcon, LockIcon, MoreIcon, RefreshIcon, SendIcon, ShieldIcon, StopIcon } from '../components/icons'
import { PullToRefresh } from '../components/PullToRefresh'
import { RenameThreadSheet } from '../components/RenameThreadSheet'
import { RuntimeOptionSheet } from '../components/RuntimeOptionSheet'
import { Sheet } from '../components/Sheet'
import { StopRunSheet } from '../components/StopRunSheet'
import { planProgress } from '../lib/agentPlan'
import { formatRelative } from '../lib/format'
import { type RuntimeChoice, runtimeChoiceKey, runtimeChoices, runtimeChoiceTitle, type SelectableChoice } from '../lib/runtimeOptions'
import { decodeRuntimeRef, encodeSessionRef, RUNTIME_ACTIVE_RUN_ID, runtimeAgentLabel, runtimeBadges, runtimeComposerMode, runtimeMessages, runtimePlan, runtimeProtocolLabel, runtimeTurnLabel } from '../lib/runtimeSession'
import { useAppStore } from '../state/appStore'

/** 离底多少像素算「停在最新一条」：只给舍入留位，和对话页同一口径。 */
const AT_BOTTOM_GAP = 8
const QUEUE_STATE_LABEL: Record<string, string> = { queued: '排队中', sending: '发送中', 'delivery-unknown': '发送结果未知' }
const QUEUE_ACTION_LABEL: Record<string, string> = { withdraw: '撤回', cancel: '取消本轮', resend: '已确认', discard: '丢弃' }

/** 旧链接（/chat/:projectId/:threadId）与 CLI 链接都落到这里，按会话目录反查完整引用。 */
export function RuntimeSessionPage() {
  const navigate = useNavigate()
  const params = useParams<{ ref?: string; projectId?: string; threadId?: string; sessionId?: string }>()
  const sessions = useAppStore((state) => state.runtimeSessions)
  const sessionsLoaded = useAppStore((state) => state.runtimeSessionsLoaded)
  const status = useAppStore((state) => state.status)
  const streams = useAppStore((state) => state.runtimeStreams)
  const approvals = useAppStore((state) => state.approvals)
  const actions = useAppStore((state) => state.actions)

  const decoded = useMemo(() => (params.ref ? decodeRuntimeRef(params.ref) : null), [params.ref])
  const ref = useMemo<AgentSessionRef | null>(() => {
    if (decoded) return decoded
    if (params.sessionId) {
      const found = sessions.find((session) => session.ref.sessionId === params.sessionId)
      return found?.ref ?? null
    }
    if (params.projectId && params.threadId) {
      const found = sessions.find((session) => session.ref.projectId === params.projectId && session.ref.sessionId === params.threadId)
      return found?.ref ?? null
    }
    return null
  }, [decoded, sessions, params.sessionId, params.projectId, params.threadId])

  const key = ref ? sessionRefKey(ref) : ''
  const stream = key ? streams[key] : undefined
  const snapshot = stream?.snapshot
  const meta = snapshot?.session ?? sessions.find((session) => sessionRefKey(session.ref) === key)
  const messages = useMemo(() => runtimeMessages(snapshot), [snapshot])
  const plan = useMemo(() => runtimePlan(snapshot?.plan), [snapshot?.plan])
  const planStats = useMemo(() => (plan ? planProgress(plan) : null), [plan])

  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const [choiceKey, setChoiceKey] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const stickRef = useRef(true)
  // 同一份意图也进 state：开关外观与对话折叠都要读它。
  const [followBottom, setFollowBottom] = useState(true)
  const writtenTopRef = useRef(0)

  /** 改变「跟随底部」意图的唯一入口：ref（同步判定用）与渲染态一起翻转，值没变时不重渲染。 */
  const applyFollow = useCallback((next: boolean) => {
    if (stickRef.current === next) return
    stickRef.current = next
    setFollowBottom(next)
  }, [])

  // 旧链接反查：会话可能在后面的分页里，直接拉全量目录再匹配。
  useEffect(() => {
    if (ref || params.ref) return
    if (status.status === 'ready') void actions.loadRuntimeSessions({ all: true, force: true })
  }, [ref, params.ref, status.status, actions])

  // 订阅在进入页面时建立，离开时退订；桌面据此停止对该会话扇出。
  useEffect(() => {
    if (!ref) return
    void actions.openRuntimeSession(ref)
    return () => {
      void actions.closeRuntimeSession(ref)
    }
  }, [ref ? sessionRefKey(ref) : '', actions])

  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    writtenTopRef.current = element.scrollTop
  }, [])

  /** 吸附开关：吸附中 → 解锁停住当前位置；已解锁 → 回到底部并重新吸附。 */
  const toggleFollow = useCallback(() => {
    if (stickRef.current) {
      applyFollow(false)
      return
    }
    applyFollow(true)
    scrollToBottom()
  }, [applyFollow, scrollToBottom])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const handleScroll = () => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight
      if (distance <= AT_BOTTOM_GAP) {
        applyFollow(true)
        writtenTopRef.current = element.scrollTop
        return
      }
      if (element.scrollTop < writtenTopRef.current - 0.5) applyFollow(false)
    }
    element.addEventListener('scroll', handleScroll, { passive: true })
    return () => element.removeEventListener('scroll', handleScroll)
  }, [applyFollow])

  useEffect(() => {
    if (stickRef.current) scrollToBottom()
  }, [messages.length, scrollToBottom])

  const running = meta?.turn.status === 'running' || meta?.turn.status === 'waiting-approval'
  const queuedTurn = meta?.turn.status === 'queued' ? meta.turn : null
  const composerMode = runtimeComposerMode(snapshot)
  const primary = derivePrimaryAction(composerMode, input.trim().length > 0, meta?.turn.status ?? 'idle')
  // sending 是当前正在跑的这一轮，不算排队（与桌面 runtimeQueueRailItems 同一口径）。
  const queue = (snapshot?.queue ?? []).filter((turn) => turn.state !== 'sending')
  // 模式 / 模型 / 配置与桌面同一口径：模型没有可选清单时只读展示当前值。
  const { choices, readonlyModel } = useMemo(() => runtimeChoices(meta), [meta])
  const activeChoice = choices.find((choice): choice is SelectableChoice => choice.kind !== 'toggle' && runtimeChoiceKey(choice) === choiceKey) ?? null

  const applyChoice = async (choice: SelectableChoice, value: string) => {
    if (!ref) return
    if (choice.kind === 'mode') await actions.setRuntimeMode(ref, value)
    else if (choice.kind === 'model') {
      if (choice.configId) await actions.setRuntimeConfigOption(ref, choice.configId, value)
      else await actions.setRuntimeModel(ref, value)
    } else await actions.setRuntimeConfigOption(ref, choice.id, value)
  }

  const toggleChoice = async (choice: Extract<RuntimeChoice, { kind: 'toggle' }>) => {
    if (!ref) return
    await actions.setRuntimeConfigOption(ref, choice.id, !choice.current)
  }

  const pendingApprovalIds = useMemo(() => new Set((snapshot?.pendingPermissions ?? []).map((item) => item.approvalRequestId).filter((id): id is string => Boolean(id))), [snapshot?.pendingPermissions])
  const sessionApprovals = approvals.filter((approval) => pendingApprovalIds.has(approval.id) || (approval.context?.sessionRef ? sessionRefKey({ ...approval.context.sessionRef, projectId: approval.context.sessionRef.projectId ?? null }) === key : false))

  const send = async () => {
    if (!ref || !input.trim() || busy) return
    setBusy(true)
    try {
      const ok = await actions.sendRuntimePrompt(ref, input)
      if (ok) {
        setInput('')
        applyFollow(true)
        scrollToBottom()
      }
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    if (!ref) return
    if (queuedTurn) {
      await actions.removeRuntimeQueued(ref, queuedTurn.operationId)
      return
    }
    await actions.cancelRuntimeTurn(ref)
    void actions.refreshRuntimeSession(ref)
  }

  const runQueueAction = async (operationId: string, action: 'withdraw' | 'cancel' | 'resend' | 'discard') => {
    if (!ref) return
    if (action === 'withdraw') await actions.removeRuntimeQueued(ref, operationId)
    else if (action === 'cancel') await actions.cancelRuntimeTurn(ref)
    else await actions.resolveRuntimeDelivery(ref, operationId)
    void actions.refreshRuntimeSession(ref)
  }

  if (!ref) {
    return (
      <div className="screen">
        <div className="stack" style={{ padding: 16 }}>
          <button type="button" className="icon-btn" aria-label="返回" onClick={() => navigate(-1)}>
            <ArrowLeftIcon size={18} />
          </button>
          <div className="empty">{params.ref || decoded ? '会话引用无效。' : sessionsLoaded ? '没有找到这个会话，可能已在电脑上删除。' : '正在查找会话…'}</div>
        </div>
      </div>
    )
  }

  const badges = meta ? runtimeBadges(meta) : []
  const canManage = meta?.capabilities.actions.rename === true
  // ACP / native 的标题由宿主维护；Agent 未声明 set_title 时降级为本地改名。
  const canRename = meta ? meta.capabilities.protocol === 'acp' || meta.capabilities.actions.rename === true : false

  return (
    <div className="chat-screen">
      <div className="chat-head">
        <button type="button" className="icon-btn" aria-label="返回" onClick={() => navigate('/sessions')}>
          <ArrowLeftIcon size={18} />
        </button>
        <div className="titles">
          <b>{meta?.title || '会话'}</b>
          <span>
            {meta ? runtimeAgentLabel(meta) : ''}
            {meta && runtimeProtocolLabel(meta) ? ` · ${runtimeProtocolLabel(meta)}` : ''}
            {meta ? ` · ${runtimeTurnLabel(meta)}` : ''}
            {meta ? ` · ${formatRelative(meta.updatedAt)}` : ''}
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="更多" onClick={() => setMoreOpen(true)}>
          <MoreIcon size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="刷新" onClick={() => void actions.refreshRuntimeSession(ref)}>
          <RefreshIcon size={16} />
        </button>
      </div>

      {badges.length > 0 ? (
        <div className="row" style={{ gap: 6, padding: '0 16px 6px', flexWrap: 'wrap' }}>
          {badges.map((badge) => (
            <span key={badge.kind} className={`chip${badge.kind === 'waiting-approval' || badge.kind === 'failed' ? ' chip-warn' : badge.kind === 'running' || badge.kind === 'queued' ? ' chip-queue' : ' chip-soft'}`}>
              {badge.label}
            </span>
          ))}
        </div>
      ) : null}

      <PullToRefresh className="chat-scroll" scrollRef={scrollRef} onRefresh={() => actions.refreshRuntimeSession(ref)}>
        {stream?.status === 'loading' ? <div className="day">正在载入会话…</div> : null}
        {stream?.status === 'error' ? <div className="day">载入失败，下拉重试。</div> : null}
        {stream?.cached ? <div className="day">电脑未响应，当前显示手机缓存内容。</div> : null}
        {messages.length > 0 ? <div className="day">今天</div> : null}
        <Conversation messages={messages} deltas={{}} activeRunId={running ? RUNTIME_ACTIVE_RUN_ID : null} onOpenFile={() => undefined} pinnedToBottom={followBottom} />
        {(snapshot?.children ?? []).length > 0 ? (
          <div className="card list">
            {(snapshot?.children ?? []).map((link) => (
              <button key={sessionRefKey(link.session)} type="button" className="thread" onClick={() => navigate(`/session/${encodeSessionRef(link.session)}`)}>
                <div className="thread-main">
                  <div className="thread-title">↳ {link.association.title ?? link.session.sessionId}</div>
                  <div className="thread-sub">{link.association.description ?? '子会话'}</div>
                </div>
                <div className="thread-end">
                  <ChevronRightIcon size={15} />
                </div>
              </button>
            ))}
          </div>
        ) : null}
        {(snapshot?.pendingElicitations ?? []).map((request) => (
          <div key={request.requestId} className="card">
            <div className="host-main" style={{ textAlign: 'left' }}>
              <b>{request.message || 'Agent 需要你填写信息'}</b>
              <span>表单请求暂不支持在手机上提交，请在电脑端处理。</span>
            </div>
          </div>
        ))}
        {sessionApprovals.map((approval) => (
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
        {planStats || queue.length > 0 ? (
          <div className="composer-above">
            {planStats ? <PlanChip progress={planStats} active={running} onOpen={() => setPlanOpen(true)} /> : null}
            {queue.length > 0 ? (
              <div className="queued-panel">
                <span className="queued-panel-head">
                  <b>队列 {queue.length} 条</b>
                  <span className="queued-panel-note">由电脑端派发</span>
                </span>
                {queue.map((turn) => (
                  <span key={turn.operationId} className="queued-panel-item">
                    <span className="queued-panel-text">
                      {QUEUE_STATE_LABEL[turn.state] ?? turn.state} · {turn.text?.trim() || turn.messageRef}
                    </span>
                    <span className="row" style={{ gap: 4 }}>
                      {deriveQueuedTurnActions(turn.state).map((action) => (
                        <button key={action} type="button" className="link" onClick={() => void runQueueAction(turn.operationId, action)}>
                          {QUEUE_ACTION_LABEL[action] ?? action}
                        </button>
                      ))}
                    </span>
                  </span>
                ))}
                {queue.some((turn) => turn.state === 'delivery-unknown') ? <span className="queued-panel-more">发送结果未知的消息不会自动重发；确认后按原样重新发送。</span> : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {composerMode === 'readonly' ? (
          <div className="composer-card">
            <div className="run-strip">
              <span className="dot dot-muted" />
              <span>只读会话：内容随电脑端实时追加，手机不提供发送入口。</span>
            </div>
          </div>
        ) : null}

        {/* 提问卡（含 ACP MCP ask_user）出现时只隐藏输入框，保留计划/排队与审批卡；补充回答在卡片内完成。 */}
        {composerMode !== 'readonly' && composerMode !== 'hidden' && !sessionApprovals.some((approval) => approval.kind === 'question') ? (
          <div className="composer-card">
            {running || queuedTurn ? (
              <div className="run-strip">
                <span className={queuedTurn ? 'dot dot-warn' : 'dot dot-run pulse'} />
                <span>{queuedTurn ? '排队中' : meta?.turn.status === 'waiting-approval' ? '等待审批' : '正在运行'}</span>
                <button type="button" className="stop-pill" aria-label={queuedTurn ? '撤回本轮' : '停止本次运行'} onClick={() => (queuedTurn ? void stop() : setConfirmStop(true))}>
                  <StopIcon size={12} />
                  {queuedTurn ? '撤回' : '停止'}
                </button>
              </div>
            ) : null}
            <div className="composer-options-row">
              <div className="composer-options">
                {choices.map((choice) =>
                  choice.kind === 'toggle' ? (
                    <button key={runtimeChoiceKey(choice)} type="button" className={`model-chip${choice.current ? ' is-on' : ''}`} aria-pressed={choice.current} onClick={() => void toggleChoice(choice)}>
                      <LayersIcon size={13} />
                      <span className="model-chip-label">{choice.label}</span>
                    </button>
                  ) : (
                    <button key={runtimeChoiceKey(choice)} type="button" className="model-chip" onClick={() => setChoiceKey(runtimeChoiceKey(choice))}>
                      {choice.kind === 'mode' ? <ShieldIcon size={13} /> : choice.kind === 'model' ? <CpuIcon size={13} /> : <LayersIcon size={13} />}
                      <span className="model-chip-label">{choice.label}</span>
                      <ChevronDownIcon size={12} />
                    </button>
                  ),
                )}
                {readonlyModel ? (
                  <span className="model-chip is-readonly" aria-label={`当前模型 ${readonlyModel}`}>
                    <CpuIcon size={13} />
                    <span className="model-chip-label">{`模型 · ${readonlyModel}`}</span>
                  </span>
                ) : null}
              </div>
              <button type="button" className={`stick-chip${followBottom ? ' on' : ''}`} aria-pressed={followBottom} aria-label={followBottom ? '已吸附：新内容自动跟随，点按取消吸附' : '已取消吸附，点按回到底部并重新吸附'} onClick={toggleFollow}>
                {followBottom ? <LockIcon size={12} /> : <ChevronDownIcon size={12} />}
                <span>{followBottom ? '吸附' : '回到底部'}</span>
              </button>
            </div>
            <div className="field">
              <textarea
                rows={1}
                placeholder={running ? (composerMode === 'steer' ? '插话，立刻补到正在运行的一轮…' : '先排队，这一轮结束后自动开始…') : '发消息给 Agent…'}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void send()
                  }
                }}
              />
              <button type="button" className="send" aria-label={primary === 'stop' ? '停止本次运行' : '发送'} disabled={primary === 'send' ? !input.trim() || busy : false} onClick={() => (primary === 'stop' ? setConfirmStop(true) : void send())}>
                {primary === 'stop' ? <StopIcon size={16} /> : <SendIcon size={16} />}
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <StopRunSheet open={confirmStop} hint={meta ? `「${meta.title || '会话'}」会立即中断，已完成的工具调用会保留。` : undefined} onClose={() => setConfirmStop(false)} onConfirm={() => void stop()} />

      <Sheet open={moreOpen} title="会话操作" onClose={() => setMoreOpen(false)}>
        <div className="stack">
          {canRename ? (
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
                <span>{meta?.title || '当前标题为空'}</span>
              </div>
            </button>
          ) : null}
          {canManage ? (
            <button
              type="button"
              className="card sec-card"
              onClick={() => {
                setMoreOpen(false)
                void actions.archiveRuntimeSession(ref, meta?.state !== 'archived').then(() => navigate('/sessions'))
              }}
            >
              <div className="host-main" style={{ textAlign: 'left' }}>
                <b>{meta?.state === 'archived' ? '恢复会话' : '归档会话'}</b>
                <span>{meta?.state === 'archived' ? '回到会话列表，可继续发送' : '从会话列表移出，正文保留'}</span>
              </div>
            </button>
          ) : null}
          {snapshot?.usage ? (
            <div className="card">
              <div className="host-main" style={{ textAlign: 'left' }}>
                <b>用量</b>
                <span>
                  输入 {snapshot.usage.inputTokens} · 输出 {snapshot.usage.outputTokens} · 调用 {snapshot.usage.calls} 次
                </span>
              </div>
            </div>
          ) : null}
        </div>
      </Sheet>

      <RenameThreadSheet open={renameOpen} initial={meta?.title ?? ''} onClose={() => setRenameOpen(false)} onSubmit={(title) => actions.renameRuntimeSession(ref, title)} />
      <PlanSheet open={planOpen} plan={plan} active={running} onClose={() => setPlanOpen(false)} />
      <RuntimeOptionSheet
        open={Boolean(activeChoice)}
        title={activeChoice ? runtimeChoiceTitle(meta, activeChoice) : '选择'}
        note="修改会立即写回电脑端会话，下一轮发送沿用。"
        options={activeChoice ? activeChoice.options : []}
        value={activeChoice ? activeChoice.current : ''}
        onClose={() => setChoiceKey(null)}
        onSelect={(value) => {
          if (activeChoice) void applyChoice(activeChoice, value)
        }}
      />
    </div>
  )
}
