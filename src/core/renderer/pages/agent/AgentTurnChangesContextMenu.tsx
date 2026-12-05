import { Copy, FileText, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from '../../lib/clipboard'
import { type AgentTurnChangedFile, buildTurnChangesClipboardText, type TurnChangesClipboardMode } from './agent.turnChanges'

interface AgentTurnChangesContextMenuProps {
  x: number
  y: number
  /** 本轮改动文件：与卡片展示同一份数据，复制的是整个轮次而不是卡片上可见的那几条。 */
  files: AgentTurnChangedFile[]
  onClose: () => void
}

/** 复制项：名字给对话里贴、路径给工具/终端贴，两条都只拼一遍文本、只写一次剪贴板。 */
const COPY_ACTIONS: Array<{ mode: TurnChangesClipboardMode; labelKey: string; copiedKey: string; icon: LucideIcon }> = [
  { mode: 'name', labelKey: 'localAgent.turnChanges.copyNames', copiedKey: 'localAgent.turnChanges.copiedNames', icon: Copy },
  { mode: 'path', labelKey: 'localAgent.turnChanges.copyPaths', copiedKey: 'localAgent.turnChanges.copiedPaths', icon: FileText },
]

/**
 * 改动大卡片的右键菜单：只做「复制改动文件清单」这一件事，点完即关。
 * 弹层沿用右键入菜单的统一写法——portal 到 body、pointerdown 外部关闭、
 * Escape 关闭、滚动即关（滚动不冒泡，必须在捕获阶段监听）。
 */
export function AgentTurnChangesContextMenu({ x, y, files, onClose }: AgentTurnChangesContextMenuProps) {
  const { t } = useI18n()
  const width = 232
  const height = 108
  const padding = 8
  const left = Math.min(Math.max(padding, x), window.innerWidth - width - padding)
  const top = Math.min(Math.max(padding, y), window.innerHeight - height - padding)

  const handleCopy = useCallback(
    async (mode: TurnChangesClipboardMode, copiedKey: string) => {
      const text = buildTurnChangesClipboardText(files, mode)
      const copied = text ? await copyTextToClipboard(text) : false
      if (!copied) {
        toast.error(t('localAgent.turnChanges.copyFailed'))
        onClose()
        return
      }
      toast.success(t(copiedKey, { count: String(text.split('\n').length) }))
      onClose()
    },
    [files, onClose, t],
  )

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

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: 容器只用来阻断冒泡，真正的可聚焦交互是下面两个菜单按钮
    // biome-ignore lint/a11y/useKeyWithClickEvents: 同上——键盘入口是菜单按钮自身，容器不需要再挂键盘事件
    <div
      className="fixed z-[9998] min-w-[232px] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-1.5 shadow-[var(--shadow-popover)]"
      style={{ top, left }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="px-2.5 py-1.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.turnChanges.menuTitle', { count: String(files.length) })}</div>
      {COPY_ACTIONS.map((action, index) => (
        <button
          key={action.mode}
          type="button"
          className={`flex w-full items-center gap-2 rounded-[10px] px-2.5 py-2 text-left text-[12px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] ${index > 0 ? 'mt-0.5' : ''}`}
          onClick={() => {
            void handleCopy(action.mode, action.copiedKey)
          }}
        >
          <action.icon className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
          {t(action.labelKey)}
        </button>
      ))}
    </div>,
    document.body,
  )
}
