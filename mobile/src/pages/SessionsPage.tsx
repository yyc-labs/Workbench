import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AgentQueuedIndicator } from 'workbench-agent-ui'
import { ComposeSheet } from '../components/ComposeSheet'
import { ConnPill } from '../components/ConnPill'
import { MonitorIcon, PlusIcon, StopIcon } from '../components/icons'
import { PullToRefresh } from '../components/PullToRefresh'
import { StopRunSheet } from '../components/StopRunSheet'
import { ProjectSections } from '../components/ThreadList'
import { formatElapsedMs, formatSpend, isActiveStatus, runElapsedMs, statusLabel } from '../lib/format'
import { orderThreadsByStart } from '../lib/threadOrder'
import { useNow } from '../lib/useNow'
import { type RemoteThread, useAppStore } from '../state/appStore'

function threadKey(thread: RemoteThread): string {
  return `${thread.projectId}/${thread.id}`
}

function RunningThreadCard({ thread, now, onStop }: { thread: RemoteThread; now: number; onStop: () => void }) {
  const navigate = useNavigate()
  const anchor = useAppStore((state) => state.runAnchors[thread.id])
  const projectName = useAppStore((state) => state.projects.find((project) => project.id === thread.projectId)?.name ?? thread.projectId.slice(0, 6))
  // 耗时由手机自己算：每秒重算一次，不再等主机的状态事件把数字顶上去。
  const elapsed = runElapsedMs({ now, anchor, runId: thread.lastRunId, activeRunStartedAt: thread.activeRunStartedAt, createdAt: thread.createdAt })
  const pending = thread.pendingApprovalCount ?? 0
  // 状态本身已经是「等审批」时，即使目录里还没带上计数也按待审批渲染。
  const awaiting = pending > 0 || thread.status === 'waiting-approval'
  // 运行中的卡片显示「到目前为止」的花费：每轮结束会由电脑端重算。
  const spend = formatSpend(thread.spend)
  // 排队条数：电脑端队列 + 电脑窗口里还没进队列的（与列表行、对话页同一个口径）。
  const queued = (thread.queuedCount ?? 0) + (thread.pendingSendCount ?? 0)
  return (
    <div className="card run-card" onClick={() => navigate(`/chat/${thread.projectId}/${thread.id}`)}>
      <div className="run-head">
        <span className={`dot ${awaiting ? 'dot-warn' : 'dot-run pulse'}`} />
        <span className={`run-label${awaiting ? ' run-label-warn' : ''}`}>{statusLabel(thread.status)}</span>
        {elapsed !== null ? <span className="run-time">{formatElapsedMs(elapsed)}</span> : null}
      </div>
      <div className="run-title">{thread.title || '未命名会话'}</div>
      <div className="run-meta">
        <span className="chip chip-project">{projectName}</span>
        {pending > 0 ? <span className="chip chip-warn">待审批 {pending} 个</span> : null}
        {queued > 0 ? (
          <span className="chip chip-queue" title={`本会话有 ${queued} 条消息在排队`}>
            <AgentQueuedIndicator count={queued} size={11} showCount />
            <span>排队</span>
          </span>
        ) : null}
        {spend ? <span className="chip chip-spend">{spend}</span> : null}
      </div>
      <div className="progress">
        <i />
      </div>
      <div className="run-actions">
        <span className="link">打开对话 →</span>
        <button
          type="button"
          className="stop-btn"
          onClick={(event) => {
            event.stopPropagation()
            onStop()
          }}
        >
          <StopIcon size={13} />
          停止
        </button>
      </div>
    </div>
  )
}

export function SessionsPage() {
  const navigate = useNavigate()
  const threads = useAppStore((state) => state.threads)
  const projects = useAppStore((state) => state.projects)
  const projectsLoaded = useAppStore((state) => state.projectsLoaded)
  const activeRunByThread = useAppStore((state) => state.activeRunByThread)
  const actions = useAppStore((state) => state.actions)
  const status = useAppStore((state) => state.status)
  const [composeOpen, setComposeOpen] = useState(false)
  const [stopKey, setStopKey] = useState<string | null>(null)

  const ready = status.status === 'ready'

  useEffect(() => {
    if (composeOpen && ready && !projectsLoaded) void actions.refreshAll()
  }, [composeOpen, ready, projectsLoaded, actions])

  // 运行中的会话按「先开始的在前」固定排列：只认这一轮的开始时间，不跟着状态事件刷新的
  // updatedAt 走，并行的多条会话任何一条收到事件都不会把另一条挤下去（规则见 lib/threadOrder）。
  const runningThreads = useMemo(() => orderThreadsByStart(threads.filter((thread) => !thread.archivedAt && isActiveStatus(thread.status))), [threads])
  // 只在真的有运行中会话时每秒走一格：空闲页面不空转定时器。
  const now = useNow(runningThreads.length > 0)
  // 停止确认只认被点的那一条；那一条自己结束（或被桌面端停掉）时面板自动收起。
  const stopThread = stopKey ? (runningThreads.find((thread) => threadKey(thread) === stopKey) ?? null) : null

  return (
    <div className="screen">
      {/* 下拉同步：错过一次推送时也能自己拉一把，同步完指示条会明确说「已同步」。 */}
      <PullToRefresh className="screen-body with-tabs" onRefresh={() => actions.syncNow()}>
        <div style={{ paddingTop: 8 }} className="stack">
          <div className="row between">
            <ConnPill />
            <button type="button" className="icon-btn" aria-label="切换电脑" onClick={() => navigate('/connect')}>
              <MonitorIcon size={16} />
            </button>
          </div>
          <div className="row between" style={{ marginTop: 4 }}>
            <h2 className="screen-title">会话</h2>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="link" onClick={() => navigate('/cli')}>
                CLI 会话
              </button>
              <button type="button" className="icon-btn icon-btn-soft" aria-label="新建会话" onClick={() => setComposeOpen(true)}>
                <PlusIcon size={17} />
              </button>
            </div>
          </div>

          {runningThreads.length > 0 ? (
            <div className="stack stack-tight">
              <div className="section-label section-label-run" style={{ marginTop: 6 }}>
                <span className="dot dot-run" />
                正在运行 · {runningThreads.length} 个
              </div>
              {runningThreads.map((thread) => (
                <RunningThreadCard key={threadKey(thread)} thread={thread} now={now} onStop={() => setStopKey(threadKey(thread))} />
              ))}
            </div>
          ) : null}

          <ProjectSections threads={threads} projects={projects} />
        </div>
      </PullToRefresh>

      <StopRunSheet
        open={Boolean(stopThread)}
        hint={stopThread ? `「${stopThread.title || '未命名会话'}」会立即中断，已完成的工具调用会保留。` : undefined}
        onClose={() => setStopKey(null)}
        onConfirm={() => {
          if (!stopThread) return
          const runId = activeRunByThread[stopThread.id] ?? stopThread.lastRunId
          if (runId) void actions.cancelRun(stopThread.projectId, runId)
        }}
      />

      <ComposeSheet
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        onCreated={(projectId, threadId) => {
          setComposeOpen(false)
          navigate(`/chat/${projectId}/${threadId}`)
        }}
      />
    </div>
  )
}
