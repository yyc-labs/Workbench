import { Archive, ArchiveRestore, type LucideIcon, Trash2 } from 'lucide-react'
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { LocalAgentThreadSummary } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'

interface AgentThreadContextMenuProps {
  x: number
  y: number
  /** 被右键的会话：菜单标题显示它的名字，菜单项按归档状态切换。 */
  thread: LocalAgentThreadSummary
  archived: boolean
  onClose: () => void
  onArchive: () => void
  onRestore: () => void
  onDelete: () => void
}

/**
 * 侧栏会话行的右键菜单：「归档 / 恢复」与「删除」。
 * 归档只是隐藏，删除会抹掉磁盘上的会话；删除必须由上层再弹二次确认，这里只负责触发。
 * 弹层写法与其它右键菜单一致：portal 到 body、外部 pointerdown / Escape / 滚动即关。
 */
export function AgentThreadContextMenu({ x, y, thread, archived, onClose, onArchive, onRestore, onDelete }: AgentThreadContextMenuProps) {
  const { t } = useI18n()
  const width = 232
  const height = 136
  const padding = 8
  const left = Math.min(Math.max(padding, x), window.innerWidth - width - padding)
  const top = Math.min(Math.max(padding, y), window.innerHeight - height - padding)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = () => onClose()
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [onClose])

  useEffect(() => {
    const onScroll = () => onClose()
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [onClose])

  const actions: Array<{ key: 'archive' | 'restore' | 'delete'; label: string; icon: LucideIcon; destructive?: boolean; run: () => void }> = [
    archived ? { key: 'restore', label: t('localAgent.archive.restoreAction'), icon: ArchiveRestore, run: onRestore } : { key: 'archive', label: t('localAgent.archive.action'), icon: Archive, run: onArchive },
    { key: 'delete', label: t('localAgent.delete.threadAction'), icon: Trash2, destructive: true, run: onDelete },
  ]

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: 容器只用来阻断冒泡，真正的可聚焦交互是下面的菜单按钮
    // biome-ignore lint/a11y/useKeyWithClickEvents: 同上——键盘入口是菜单按钮自身，容器不需要再挂键盘事件
    <div
      className="fixed z-[9998] min-w-[232px] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-1.5 shadow-[var(--shadow-popover)]"
      style={{ top, left }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="truncate px-2.5 py-1.5 text-[10px] text-[color:var(--color-muted-foreground)]">{thread.title || t('localAgent.runTitleFallback')}</div>
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          className={`flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[color:var(--color-accent)] ${action.destructive ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-foreground)]'}`}
          onClick={() => {
            action.run()
            onClose()
          }}
        >
          <action.icon className={`h-3.5 w-3.5 shrink-0 ${action.destructive ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-muted-foreground)]'}`} strokeWidth={1.8} />
          {action.label}
        </button>
      ))}
    </div>,
    document.body,
  )
}
