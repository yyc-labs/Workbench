import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AgentQueuedIndicator } from 'workbench-agent-ui'
import { formatRelative, formatSpend, isActiveStatus, statusLabel } from '../lib/format'
import { orderThreadsByRecency, threadOrderTime } from '../lib/threadOrder'
import { type RemoteProject, type RemoteThread, useAppStore } from '../state/appStore'
import { ChevronRightIcon, ChevronUpIcon } from './icons'

export function ThreadRow({ thread }: { thread: RemoteThread }) {
  const navigate = useNavigate()
  const active = isActiveStatus(thread.status)
  const pending = thread.pendingApprovalCount ?? 0
  // 电脑窗口里「待发送」的那几条也计入：手机上要能看到「还排着」，但只能去电脑上处理。
  const desktopPending = thread.pendingSendCount ?? 0
  const queued = (thread.queuedCount ?? 0) + desktopPending
  // 花费由电脑端算好下发；没配单价或没同步到时不占位。
  const spend = formatSpend(thread.spend)
  return (
    <button type="button" className="thread" onClick={() => navigate(`/chat/${thread.projectId}/${thread.id}`)}>
      <div className="thread-main">
        <div className="thread-title">{thread.title || '未命名会话'}</div>
        <div className={`thread-sub${active ? ' ok' : pending > 0 ? ' warn' : ''}`}>
          {pending > 0 ? `待审批 · ${pending} 个请求` : active ? `${statusLabel(thread.status)} · ${formatRelative(thread.updatedAt)}` : formatRelative(thread.updatedAt)}
          {/* 排队图标只跟着自己这个会话：有排队消息的会话行才亮，一点就知道是哪一条在排。 */}
          {queued > 0 ? (
            <span className="thread-sub-queued" title={`本会话有 ${queued} 条消息在排队${desktopPending > 0 ? `（其中 ${desktopPending} 条在电脑窗口待发送，只能在电脑上处理）` : ''}`}>
              <AgentQueuedIndicator count={queued} size={11} showCount />
              <span>排队</span>
            </span>
          ) : null}
        </div>
      </div>
      <div className="thread-end">
        {spend ? <span className="chip chip-spend">{spend}</span> : null}
        {pending > 0 ? <span className="chip chip-warn">{pending}</span> : null}
        <ChevronRightIcon size={15} />
      </div>
    </button>
  )
}

/** 组里最新的排序基准时间：分组顺序只看它，运行中的会话不会把整组顶来顶去。 */
function latestOrderTime(threads: RemoteThread[]): number {
  let latest = 0
  for (const thread of threads) latest = Math.max(latest, threadOrderTime(thread))
  return latest
}

function ProjectSection({ threads, projectName, cutoff }: { threads: RemoteThread[]; projectName: string; cutoff: number }) {
  const [olderOpen, setOlderOpen] = useState(false)
  // 分桶也走同一套排序基准：运行中的会话不会被状态事件从「更早」拖回最近分组。
  const recent = cutoff > 0 ? threads.filter((thread) => threadOrderTime(thread) >= cutoff) : threads
  const older = cutoff > 0 ? threads.filter((thread) => threadOrderTime(thread) < cutoff) : []
  return (
    <div className="stack stack-tight">
      <div className="section-label" style={{ marginTop: 6 }}>
        <span className="sec-dot" />
        {projectName}
      </div>
      <div className="card list">
        {recent.map((thread) => (
          <ThreadRow key={`${thread.projectId}-${thread.id}`} thread={thread} />
        ))}
        {older.length > 0 ? (
          <button type="button" className="thread thread-older" onClick={() => setOlderOpen((open) => !open)}>
            <div className="thread-main">
              <div className="thread-title">更早的会话</div>
              <div className="thread-sub">{older.length} 个 · 点开才同步正文</div>
            </div>
            <div className="thread-end">{olderOpen ? <ChevronUpIcon size={15} /> : <ChevronRightIcon size={15} />}</div>
          </button>
        ) : null}
        {olderOpen ? older.map((thread) => <ThreadRow key={`${thread.projectId}-${thread.id}`} thread={thread} />) : null}
      </div>
    </div>
  )
}

export function ProjectSections({ threads, projects }: { threads: RemoteThread[]; projects: RemoteProject[] }) {
  const cutoff = useAppStore((state) => state.link?.pairedAt ?? 0)
  // 组内按「排序基准时间」排（运行中的会话停在开跑那一刻的位置），
  // 组顺序跟着组内最新的那条会话走，运行期间分组之间也不会互相挤位。
  const sections = useMemo(() => {
    const byProject = new Map<string, RemoteThread[]>()
    for (const thread of threads) {
      if (thread.archivedAt) continue
      const list = byProject.get(thread.projectId) ?? []
      list.push(thread)
      byProject.set(thread.projectId, list)
    }
    return [...byProject.entries()].map(([projectId, projectThreads]) => ({ projectId, projectThreads: orderThreadsByRecency(projectThreads) })).sort((left, right) => latestOrderTime(right.projectThreads) - latestOrderTime(left.projectThreads))
  }, [threads])
  return (
    <>
      {sections.length === 0 ? <div className="empty">还没有会话。点右上角「+」新建一个，或先在电脑上开启远程访问。</div> : null}
      {sections.map(({ projectId, projectThreads }) => {
        const project = projects.find((item) => item.id === projectId)
        return <ProjectSection key={projectId} threads={projectThreads} projectName={project?.name ?? projectId.slice(0, 8)} cutoff={cutoff} />
      })}
    </>
  )
}
