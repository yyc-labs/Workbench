import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatRelative, isActiveStatus, statusLabel } from '../lib/format'
import { projectTypeLabel } from '../lib/projectDisplay'
import { orderThreadsByRecency, threadOrderTime } from '../lib/threadOrder'
import { type RemoteProject, type RemoteThread, useAppStore } from '../state/appStore'
import { ChevronRightIcon, FolderIcon, PlusIcon } from './icons'
import { ProjectInsightSheet } from './ProjectInsightSheet'
import { RecentFilesSection } from './RecentFilesSection'
import { Sheet } from './Sheet'

type ProjectSheetProps = {
  project: RemoteProject | null
  open: boolean
  onClose: () => void
  onCompose: (projectId: string) => void
}

/** 项目弹窗：该项目的工作台会话，按「可用（正文已缓存）/ 可以拉取 / 已归档」分组。 */
export function ProjectSheet({ project, open, onClose, onCompose }: ProjectSheetProps) {
  const navigate = useNavigate()
  const threads = useAppStore((state) => state.threads)
  const link = useAppStore((state) => state.link)
  const actions = useAppStore((state) => state.actions)
  const [cachedIds, setCachedIds] = useState<Set<string> | null>(null)
  const [pullingId, setPullingId] = useState<string | null>(null)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [insightOpen, setInsightOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setCachedIds(null)
    setPullingId(null)
    setRestoringId(null)
    void actions
      .listCachedThreadIds()
      .then((ids) => {
        if (!cancelled) setCachedIds(ids ? new Set(ids) : null)
      })
      .catch(() => {
        if (!cancelled) setCachedIds(null)
      })
    return () => {
      cancelled = true
    }
  }, [actions, open, project?.id])

  const projectThreads = useMemo(() => (project ? orderThreadsByRecency(threads.filter((thread) => thread.projectId === project.id)) : []), [project, threads])
  const activeThreads = projectThreads.filter((thread) => !thread.archivedAt)
  const archivedThreads = projectThreads.filter((thread) => thread.archivedAt)
  const cutoff = link?.pairedAt ?? 0
  // 本地有正文缓存 = 可用；缓存层不可用时退回按配对时间判断（运行中的会话用开跑时间），
  // 避免把全部会话都说成未同步，也不会因为状态事件让分组来回跳。
  const isAvailable = (thread: RemoteThread) => (cachedIds ? cachedIds.has(thread.id) : threadOrderTime(thread) >= cutoff)
  const availableThreads = activeThreads.filter(isAvailable)
  const pullableThreads = activeThreads.filter((thread) => !isAvailable(thread))

  const openThread = (thread: RemoteThread) => {
    onClose()
    navigate(`/chat/${thread.projectId}/${thread.id}`)
  }

  const pullThread = async (thread: RemoteThread) => {
    if (!project || pullingId) return
    setPullingId(thread.id)
    try {
      const ok = await actions.pullThread(thread.projectId, thread.id)
      if (ok) openThread(thread)
    } finally {
      setPullingId(null)
    }
  }

  const restoreThread = async (thread: RemoteThread) => {
    if (!project || restoringId) return
    setRestoringId(thread.id)
    try {
      await actions.restoreThread(thread.projectId, thread.id)
    } finally {
      setRestoringId(null)
    }
  }

  if (!project) return null
  const empty = activeThreads.length === 0 && archivedThreads.length === 0

  return (
    <Sheet
      open={open}
      title={project.name}
      onClose={onClose}
      header={
        <div className="stack" style={{ marginBottom: 12 }}>
          <div className="project-sheet-sub">
            <span>{project.path}</span> <span className="meta-sep">/</span> {projectTypeLabel(project)}
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={() => onCompose(project.id)}>
            <PlusIcon size={16} />
            新建会话
          </button>
          <button
            type="button"
            className="btn btn-quiet btn-block"
            onClick={() => {
              onClose()
              navigate(`/files/${project.id}`)
            }}
          >
            <FolderIcon size={16} />
            浏览文件
          </button>
          <button type="button" className="btn btn-quiet btn-block" onClick={() => setInsightOpen(true)}>
            项目状态（Git / 运行任务）
          </button>
        </div>
      }
    >
      <div className="stack">
        {/* 项目内最近看过的文件：与项目页共用同一份记录，点一行就回到文件页打开预览。 */}
        <RecentFilesSection projectId={project.id} label="最近查看" limit={5} onBeforeOpen={onClose} />

        {empty ? <div className="empty">这个项目还没有会话，点上方「新建会话」开始。</div> : null}

        {availableThreads.length > 0 ? (
          <Group label="可用会话" count={availableThreads.length}>
            {availableThreads.map((thread) => (
              <ThreadLine key={thread.id} thread={thread} onClick={() => openThread(thread)} trailing={<ChevronRightIcon size={15} />} />
            ))}
          </Group>
        ) : null}

        {pullableThreads.length > 0 ? (
          <Group label="可以拉取的会话" count={pullableThreads.length} hint="正文还在电脑上">
            {pullableThreads.map((thread) => (
              <ThreadLine key={thread.id} thread={thread} onClick={() => void pullThread(thread)} sub={`未同步正文 · ${formatRelative(thread.updatedAt)}`} disabled={pullingId !== null} trailing={pullingId === thread.id ? <span className="spin spin-sm" /> : <span className="chip chip-soft">拉取</span>} />
            ))}
          </Group>
        ) : null}

        {archivedThreads.length > 0 ? (
          <Group label="已归档" count={archivedThreads.length} hint="恢复后回到会话列表">
            {archivedThreads.map((thread) => (
              <ThreadLine
                key={thread.id}
                thread={thread}
                sub={`已归档 · ${formatRelative(thread.updatedAt)}`}
                disabled={restoringId !== null}
                trailing={
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={restoringId === thread.id}
                    onClick={(event) => {
                      event.stopPropagation()
                      void restoreThread(thread)
                    }}
                  >
                    {restoringId === thread.id ? '恢复中…' : '恢复'}
                  </button>
                }
              />
            ))}
          </Group>
        ) : null}
      </div>
      <ProjectInsightSheet open={insightOpen} projectId={project.id} onClose={() => setInsightOpen(false)} />
    </Sheet>
  )
}

function Group({ label, count, hint, children }: { label: string; count: number; hint?: string; children: ReactNode }) {
  return (
    <div className="sheet-group">
      <div className="section-label" style={{ marginBottom: 6 }}>
        <span className="sec-dot" />
        {label}
        <span className="sheet-group-count">{count}</span>
        {hint ? <span className="sheet-group-hint">{hint}</span> : null}
      </div>
      <div className="card list">{children}</div>
    </div>
  )
}

function ThreadLine({ thread, sub, trailing, onClick, disabled = false }: { thread: RemoteThread; sub?: string; trailing?: ReactNode; onClick?: () => void; disabled?: boolean }) {
  const active = isActiveStatus(thread.status)
  const pending = thread.pendingApprovalCount ?? 0
  const subText = sub ?? (pending > 0 ? `待审批 · ${pending} 个请求` : active ? `${statusLabel(thread.status)} · ${formatRelative(thread.updatedAt)}` : formatRelative(thread.updatedAt))
  const content = (
    <>
      <div className="thread-main">
        <div className="thread-title">{thread.title || '未命名会话'}</div>
        <div className={`thread-sub${active ? ' ok' : pending > 0 ? ' warn' : ''}`}>{subText}</div>
      </div>
      <div className="thread-end">
        {pending > 0 ? <span className="chip chip-warn">{pending}</span> : null}
        {trailing}
      </div>
    </>
  )
  if (!onClick) return <div className="thread thread-static">{content}</div>
  return (
    <button type="button" className="thread" disabled={disabled} onClick={onClick}>
      {content}
    </button>
  )
}
