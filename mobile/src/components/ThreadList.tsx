import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatRelative, formatSpend, isActiveStatus, statusLabel } from '../lib/format'
import { type RemoteProject, type RemoteThread, useAppStore } from '../state/appStore'
import { ChevronRightIcon, ChevronUpIcon } from './icons'

export function ThreadRow({ thread }: { thread: RemoteThread }) {
  const navigate = useNavigate()
  const active = isActiveStatus(thread.status)
  const pending = thread.pendingApprovalCount ?? 0
  // 花费由电脑端算好下发；没配单价或没同步到时不占位。
  const spend = formatSpend(thread.spend)
  return (
    <button type="button" className="thread" onClick={() => navigate(`/chat/${thread.projectId}/${thread.id}`)}>
      <div className="thread-main">
        <div className="thread-title">{thread.title || '未命名会话'}</div>
        <div className={`thread-sub${active ? ' ok' : pending > 0 ? ' warn' : ''}`}>{pending > 0 ? `待审批 · ${pending} 个请求` : active ? `${statusLabel(thread.status)} · ${formatRelative(thread.updatedAt)}` : formatRelative(thread.updatedAt)}</div>
      </div>
      <div className="thread-end">
        {spend ? <span className="chip chip-spend">{spend}</span> : null}
        {pending > 0 ? <span className="chip chip-warn">{pending}</span> : null}
        <ChevronRightIcon size={15} />
      </div>
    </button>
  )
}

function ProjectSection({ threads, projectName, cutoff }: { threads: RemoteThread[]; projectName: string; cutoff: number }) {
  const [olderOpen, setOlderOpen] = useState(false)
  const recent = cutoff > 0 ? threads.filter((thread) => thread.updatedAt >= cutoff) : threads
  const older = cutoff > 0 ? threads.filter((thread) => thread.updatedAt < cutoff) : []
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
  const visible = threads.filter((thread) => !thread.archivedAt)
  const byProject = new Map<string, RemoteThread[]>()
  for (const thread of visible) {
    const list = byProject.get(thread.projectId) ?? []
    list.push(thread)
    byProject.set(thread.projectId, list)
  }
  const sections = [...byProject.entries()].sort((a, b) => {
    const aTime = Math.max(...a[1].map((thread) => thread.updatedAt))
    const bTime = Math.max(...b[1].map((thread) => thread.updatedAt))
    return bTime - aTime
  })
  return (
    <>
      {sections.length === 0 ? <div className="empty">还没有会话。点右上角「+」新建一个，或先在电脑上开启远程访问。</div> : null}
      {sections.map(([projectId, projectThreads]) => {
        const project = projects.find((item) => item.id === projectId)
        return <ProjectSection key={projectId} threads={projectThreads} projectName={project?.name ?? projectId.slice(0, 8)} cutoff={cutoff} />
      })}
    </>
  )
}
