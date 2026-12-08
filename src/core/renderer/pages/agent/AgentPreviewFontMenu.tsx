import { Minus, Plus } from 'lucide-react'
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import { AGENT_PREVIEW_FONT_MAX, AGENT_PREVIEW_FONT_MIN, type AgentPreviewFontMenuState, type AgentPreviewFontSteps, formatAgentPreviewFontSize } from './agentPreviewFont'

type AgentPreviewFontMenuProps = AgentPreviewFontMenuState & AgentPreviewFontSteps & { onClose: () => void }

const MENU_WIDTH = 240
const VIEWPORT_PADDING = 8

function FontSizeRow({ label, size, onStep }: { label: string; size: number; onStep: (direction: -1 | 1) => void }) {
  const { t } = useI18n()
  const atMin = size <= AGENT_PREVIEW_FONT_MIN
  const atMax = size >= AGENT_PREVIEW_FONT_MAX
  const buttonClass = 'inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:pointer-events-none disabled:opacity-35'

  return (
    <div className="flex items-center justify-between gap-3 px-2 py-1">
      <span className="text-[11px] text-[color:var(--color-foreground)]">{label}</span>
      <div className="flex items-center gap-0.5">
        <button type="button" aria-label={t('localAgent.rail.previewFont.decrease')} disabled={atMin} onClick={() => onStep(-1)} className={buttonClass}>
          <Minus className="h-3 w-3" />
        </button>
        <span className="w-8 text-center text-[12px] font-medium tabular-nums text-[color:var(--color-foreground)]">{formatAgentPreviewFontSize(size)}</span>
        <button type="button" aria-label={t('localAgent.rail.previewFont.increase')} disabled={atMax} onClick={() => onStep(1)} className={buttonClass}>
          <Plus className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}

/**
 * 预览区右键卡片：调节 Agent 右栏的 Markdown 预览字号与源码/文本字号（各自持久化）。
 * 交互沿用右键菜单约定——portal 到 body、pointerdown 外点关闭、Escape 关闭、滚动即关。
 */
export function AgentPreviewFontMenu({ x, y, showMarkdown, scrollRoot, markdownSize, sourceSize, onMarkdownStep, onSourceStep, onClose }: AgentPreviewFontMenuProps) {
  const { t } = useI18n()
  const height = 36 + (showMarkdown ? 2 : 1) * 32
  const left = Math.min(Math.max(VIEWPORT_PADDING, x), window.innerWidth - MENU_WIDTH - VIEWPORT_PADDING)
  const top = Math.min(Math.max(VIEWPORT_PADDING, y), window.innerHeight - height - VIEWPORT_PADDING)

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
    // 只有预览容器内部滚动才关闭：流式输出时对话区持续吸底滚动，不能把它一起带走。
    const onScroll = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (!scrollRoot || scrollRoot === target || scrollRoot.contains(target)) onClose()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => window.removeEventListener('scroll', onScroll, true)
  }, [onClose, scrollRoot])

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: 容器只用来阻断冒泡，可聚焦交互都在行内按钮
    // biome-ignore lint/a11y/useKeyWithClickEvents: 同上——键盘入口是行内按钮自身
    <div
      className="fixed z-[9998] w-[240px] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-1.5 shadow-[var(--shadow-popover)]"
      style={{ top, left }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="px-2.5 pb-0.5 pt-1 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.rail.previewFont.title')}</div>
      {showMarkdown ? <FontSizeRow label={t('localAgent.rail.previewFont.markdownLabel')} size={markdownSize} onStep={onMarkdownStep} /> : null}
      <FontSizeRow label={t('localAgent.rail.previewFont.sourceLabel')} size={sourceSize} onStep={onSourceStep} />
    </div>,
    document.body,
  )
}
