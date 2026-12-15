import { ChevronDown, ChevronUp, CornerUpLeft, FileText, GripVertical, Image as ImageIcon, Loader2, RotateCcw, Send, Trash2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import type { LocalAgentImageAttachment } from '../../../shared/localAgent/types'
import { FileIcon } from '../../components/FileIcon'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import type { AgentQueueInterjectBlock, AgentQueueRow } from './agentQueue'

/**
 * 输入框上方唯一的排队卡：本会话还没派发的排队消息、已派发等槽位的 native run、
 * 其它会话的排队项，都在这一张卡里按入队时间排成一条线。
 *
 * 行的主体就是消息内容（无标题栏）；动作常显：插话 / 收回输入框 / 重试 / 删除。
 * 折叠把手在卡片外侧上方居中，仅悬停本卡时淡入。
 */
export function AgentQueueCard({ rows, active, composerEmpty = false, onInterject, onRecall, onRemove, onRetry, onMove, onSelectThread }: AgentQueueCardProps) {
  const { t } = useI18n()
  const [collapsed, setCollapsed] = useState(false)
  const [othersOpen, setOthersOpen] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [injectingId, setInjectingId] = useState<string | null>(null)

  const mine = rows.filter((row) => !row.otherThread)
  const others = rows.filter((row) => row.otherThread)
  const visible = collapsed ? mine.slice(0, 1) : mine

  // 新消息入队时自动展开，保证刚排上的那条可见。
  const prevCountRef = useRef(mine.length)
  useEffect(() => {
    if (mine.length > prevCountRef.current) setCollapsed(false)
    prevCountRef.current = mine.length
  }, [mine.length])

  if (rows.length === 0) return null

  const toggleCollapsed = () => {
    if (mine.length < 2) return
    if (window.getSelection()?.toString()) return
    setCollapsed((current) => !current)
  }

  /** 跨来源不可拖：run 已经派发，把它拖到没派发的 turn 后面等于让主进程乱序起跑。 */
  const canDropOn = (target: AgentQueueRow) => {
    if (!draggingId || !onMove) return false
    const dragged = rows.find((row) => row.id === draggingId)
    return Boolean(dragged && dragged.id !== target.id && dragged.source === target.source && dragged.otherThread === target.otherThread)
  }

  const renderRow = (row: AgentQueueRow) => (
    <QueueRow
      key={row.id}
      row={row}
      active={active}
      single={mine.length === 1}
      composerEmpty={composerEmpty}
      draggable={Boolean(onMove) && row.source !== 'demo'}
      dragging={draggingId === row.id}
      dragOver={dragOverId === row.id}
      injecting={injectingId === row.id}
      onDragStart={() => setDraggingId(row.id)}
      onDragOverTarget={() => {
        if (canDropOn(row)) setDragOverId(row.id)
      }}
      onDragLeaveTarget={() => setDragOverId((current) => (current === row.id ? null : current))}
      onDropTarget={() => {
        if (draggingId && canDropOn(row)) onMove?.(rows.find((item) => item.id === draggingId) as AgentQueueRow, row)
        setDraggingId(null)
        setDragOverId(null)
      }}
      onDragEnd={() => {
        setDraggingId(null)
        setDragOverId(null)
      }}
      onOpenThread={() => {
        if (row.otherThread && row.threadId) onSelectThread?.(row.threadId)
      }}
      onInterject={
        onInterject
          ? async () => {
              setInjectingId(row.id)
              try {
                await onInterject(row)
              } finally {
                setInjectingId(null)
              }
            }
          : undefined
      }
      onRecall={onRecall ? () => onRecall(row) : undefined}
      onRemove={onRemove ? () => onRemove(row) : undefined}
      onRetry={onRetry ? () => onRetry(row) : undefined}
    />
  )

  return (
    <section aria-label={t('localAgent.sendQueue.title')} className="group/queue w-full min-w-0">
      {mine.length > 1 ? (
        <div className="mb-1.5 flex justify-center opacity-0 transition-opacity duration-150 group-hover/queue:opacity-100">
          <Tooltip content={t(collapsed ? 'localAgent.sendQueue.expand' : 'localAgent.sendQueue.collapse')} delayMs={120} interactive={false}>
            <button
              type="button"
              tabIndex={-1}
              className="group/toggle flex h-4 w-16 items-center justify-center rounded-full bg-transparent outline-none"
              onClick={toggleCollapsed}
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? 'localAgent.sendQueue.expand' : 'localAgent.sendQueue.collapse')}
            >
              <span className="block h-1 w-8 rounded-full bg-[color:var(--color-muted-foreground)]/45 transition-colors group-hover/toggle:bg-[color:var(--color-muted-foreground)]/65" />
            </button>
          </Tooltip>
        </div>
      ) : null}
      <div className="overflow-hidden rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)]">
        <div className="max-h-[240px] space-y-0.5 overflow-y-auto px-1.5 pb-1.5 pt-1.5">
          {visible.map(renderRow)}
          {others.length > 0 ? (
            <div className={cn(mine.length > 0 && 'mt-1 border-t border-[color:var(--color-border)]/70 pt-1')}>
              <button
                type="button"
                className="flex w-full items-center gap-1.5 rounded-[12px] px-2 py-1.5 text-left text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]"
                aria-expanded={othersOpen}
                onClick={() => setOthersOpen((open) => !open)}
              >
                <span className="min-w-0 flex-1 truncate">{t('localAgent.sendQueue.otherThreads', { count: String(others.length) })}</span>
                {othersOpen ? <ChevronUp className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />}
              </button>
              {othersOpen ? <div className="mt-1 space-y-1">{others.map(renderRow)}</div> : null}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}

type AgentQueueCardProps = {
  rows: AgentQueueRow[]
  /** 本会话是否有活动 run：运行中才谈得上插话。 */
  active: boolean
  /** 输入框是否彻底为空：空输入框 + 单条排队时，「收回」就是把内容搬回输入框。 */
  composerEmpty?: boolean
  onInterject?: (row: AgentQueueRow) => Promise<void> | void
  onRecall?: (row: AgentQueueRow) => void
  onRemove?: (row: AgentQueueRow) => void
  onRetry?: (row: AgentQueueRow) => void
  /** 同来源内的拖拽排序。 */
  onMove?: (from: AgentQueueRow, to: AgentQueueRow) => void
  onSelectThread?: (threadId: string) => void
}

type QueueRowProps = {
  row: AgentQueueRow
  active: boolean
  single: boolean
  composerEmpty: boolean
  draggable: boolean
  dragging: boolean
  dragOver: boolean
  injecting: boolean
  onDragStart: () => void
  onDragOverTarget: () => void
  onDragLeaveTarget: () => void
  onDropTarget: () => void
  onDragEnd: () => void
  onOpenThread: () => void
  onInterject?: () => Promise<void> | void
  onRecall?: () => void
  onRemove?: () => void
  onRetry?: () => void
}

function QueueRow({ row, active, single, composerEmpty, draggable, dragging, dragOver, injecting, onDragStart, onDragOverTarget, onDragLeaveTarget, onDropTarget, onDragEnd, onOpenThread, onInterject, onRecall, onRemove, onRetry }: QueueRowProps) {
  const { t } = useI18n()
  const status = row.state === 'delivery-unknown' ? t('localAgent.sendQueue.stateUnknown') : row.source === 'run' ? t('localAgent.sendQueue.stateDispatched') : null
  const recallLabel = composerEmpty && single ? t('localAgent.sendQueue.editToComposer') : t('localAgent.sendQueue.recall')
  const removeLabel = row.state === 'delivery-unknown' ? t('agentRuntime.queue.discard') : t('localAgent.sendQueue.remove')

  return (
    <div
      draggable={draggable}
      className={cn('group rounded-[14px] px-2 py-1.5 transition-colors', !single && 'cursor-pointer', dragging ? 'opacity-50' : 'hover:bg-[color:var(--color-accent)]/45', dragOver && 'bg-[color:var(--color-accent)]/45 ring-1 ring-[color:var(--color-primary)]/40')}
      onDragStart={(event) => {
        if (!draggable) return
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', row.id)
        onDragStart()
      }}
      onDragOver={(event) => {
        onDragOverTarget()
        if (dragOver) event.preventDefault()
      }}
      onDragLeave={onDragLeaveTarget}
      onDrop={(event) => {
        if (!dragOver) return
        event.preventDefault()
        onDropTarget()
      }}
      onDragEnd={onDragEnd}
    >
      <div className="flex items-start gap-1.5">
        {/* biome-ignore lint/a11y/useSemanticElements: 正文要保持可选中复制，折叠另有顶部把手作键盘入口 */}
        <div
          role="button"
          tabIndex={single ? -1 : 0}
          aria-disabled={single ? true : undefined}
          className="flex min-w-0 flex-1 items-start gap-1.5 rounded-[10px] text-left outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--color-primary)]/40"
          onClick={row.otherThread ? onOpenThread : undefined}
        >
          <span className="flex shrink-0 self-center">
            <GripVertical className={cn('h-3 w-3 text-[color:var(--color-muted-foreground)]/50', draggable ? 'opacity-60 transition-opacity group-hover:opacity-100' : 'invisible')} strokeWidth={1.8} />
          </span>
          {/* 列方向 flex：把 Tooltip 的 inline-flex 触发器变成 flex 子项，避免行内基线把首行字高撑出多余留白。 */}
          <div className="flex min-w-0 flex-1 flex-col">
            <QueuePromptLine text={row.text || t(row.imageCount ? 'localAgent.sendQueue.imageOnly' : row.fileCount ? 'localAgent.sendQueue.filesOnly' : 'localAgent.sendQueue.notesOnly')} />
            {row.images.length > 0 || row.imageCount > row.images.length ? (
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {row.images.map((attachment) => (
                  <QueueImage key={attachment.id} attachment={attachment} />
                ))}
                {row.imageCount > row.images.length ? <CountBadge icon={<ImageIcon className="h-3 w-3" strokeWidth={1.8} />} count={row.imageCount - row.images.length} /> : null}
              </div>
            ) : null}
            {row.files.length > 0 || row.fileCount > row.files.length ? (
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {row.files.map((file) => (
                  <span key={file.id} className="inline-flex max-w-[160px] items-center gap-1 rounded-full bg-[color:var(--color-card)]/60 px-1.5 py-0.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]" title={file.path}>
                    {file.kind === 'directory' ? <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={1.7} /> : <FileIcon path={file.relativePath ?? file.name} className="h-3.5 w-3.5 shrink-0" />}
                    <span className="truncate">
                      {file.name}
                      {file.kind === 'directory' ? '/' : ''}
                    </span>
                  </span>
                ))}
                {row.fileCount > row.files.length ? <CountBadge icon={<FileText className="h-3 w-3" strokeWidth={1.8} />} count={row.fileCount - row.files.length} /> : null}
              </div>
            ) : null}
            {row.noteCount > 0 ? <div className="mt-1 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.sendQueue.notes', { count: String(row.noteCount) })}</div> : null}
            {row.error ? (
              <div className="mt-0.5 text-[10px] leading-4 text-[color:var(--color-destructive)]">{t('localAgent.sendQueue.failed', { error: row.error })}</div>
            ) : status ? (
              <div className="mt-0.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{status}</div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {injecting ? (
            <span className="inline-flex items-center gap-1 px-1 text-[10.5px] text-[color:var(--color-muted-foreground)]">
              <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />
              {t('localAgent.sendQueue.sending')}
            </span>
          ) : (
            <>
              {row.error && onRetry ? (
                <button type="button" className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onRetry}>
                  <RotateCcw className="h-3 w-3" strokeWidth={1.9} />
                  {t('localAgent.sendQueue.retry')}
                </button>
              ) : onInterject ? (
                <Tooltip content={row.canInterject ? t('localAgent.sendQueue.sendNowHint') : interjectBlockHint(row.interjectBlockedReason, t)} delayMs={120} interactive={false}>
                  <button
                    type="button"
                    className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[10.5px] font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={!row.canInterject || !active}
                    onClick={() => void onInterject()}
                  >
                    <Send className="h-3 w-3" strokeWidth={1.9} />
                    {t('localAgent.sendQueue.interject')}
                  </button>
                </Tooltip>
              ) : null}
              {onRecall ? (
                <Tooltip content={recallLabel} delayMs={120} interactive={false}>
                  <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onRecall} aria-label={recallLabel}>
                    <CornerUpLeft className="h-3.5 w-3.5" strokeWidth={1.8} />
                  </button>
                </Tooltip>
              ) : null}
              {onRemove ? (
                <Tooltip content={removeLabel} delayMs={120} interactive={false}>
                  <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-destructive)]/10 hover:text-[color:var(--color-destructive)]" onClick={onRemove} aria-label={removeLabel}>
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                  </button>
                </Tooltip>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

/** 插话不可用的原因 → 说明文案：置灰必须讲清为什么，而不是让用户撞一个没反应的按钮。 */
function interjectBlockHint(reason: AgentQueueInterjectBlock | undefined, t: (key: string) => string): string {
  if (reason === 'already-dispatched') return t('localAgent.sendQueue.blockDispatched')
  if (reason === 'dispatch-failed') return t('localAgent.sendQueue.blockFailed')
  if (reason === 'demo') return t('localAgent.sendQueue.blockDemo')
  return t('localAgent.sendQueue.autoHint')
}

/** 已读回过的水位路径图片：落盘路径固定，按 attachment.id 缓存，避免卡片每次重绘都读盘。 */
const resolvedImages = new Map<string, string>()

/** 排队项里的图片：本窗口提交过直接用内存里的 dataUrl，native 排队 run 按落盘路径读回。 */
function QueueImage({ attachment }: { attachment: LocalAgentImageAttachment }) {
  const cached = attachment.dataUrl ?? resolvedImages.get(attachment.id) ?? null
  const [src, setSrc] = useState<string | null>(cached)

  useEffect(() => {
    if (src || !attachment.path) return
    let cancelled = false
    void window.electronAPI
      .readLocalImageAsDataUrl(attachment.path)
      .then((data) => {
        if (!data) return
        resolvedImages.set(attachment.id, data)
        if (!cancelled) setSrc(data)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [attachment.id, attachment.path, src])

  if (!src) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[color:var(--color-card)]/60 px-1.5 py-0.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]" title={attachment.path ?? attachment.name}>
        <ImageIcon className="h-3 w-3 shrink-0" strokeWidth={1.7} />
        <span className="max-w-[120px] truncate">{attachment.name}</span>
      </span>
    )
  }
  return <img src={src} alt={attachment.name} className="h-6 w-6 rounded-[5px] border border-[color:var(--color-border)] object-cover" draggable={false} />
}

function CountBadge({ icon, count }: { icon: React.ReactNode; count: number }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[color:var(--color-card)]/60 px-1.5 py-0.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">
      {icon}
      {count}
    </span>
  )
}

/**
 * 队列消息正文：只占一行，超出即省略号；真溢出了才挂 Tooltip。
 * 溢出判断靠 scrollWidth，面板宽度跟着变时也准。
 */
function QueuePromptLine({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [truncated, setTruncated] = useState(false)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setTruncated(element.scrollWidth > element.clientWidth + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text])

  return (
    <Tooltip content={<span className="block whitespace-pre-wrap break-words">{text}</span>} disabled={!truncated} delayMs={140} interactive={false} className="w-full min-w-0">
      <div ref={ref} className="w-full min-w-0 truncate text-[12px] leading-5 text-[color:var(--color-foreground)]">
        {text}
      </div>
    </Tooltip>
  )
}
