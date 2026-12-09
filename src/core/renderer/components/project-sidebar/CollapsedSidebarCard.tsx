import { Maximize2, X } from 'lucide-react'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'

/** 卡片与折叠轨触发按钮之间的水平间隙 */
const CARD_GAP = 8
const VIEWPORT_PADDING = 12

type CollapsedSidebarCardProps = {
  /** 折叠轨上的触发按钮：卡片按它的视口矩形贴着轨道定位，窗口尺寸变化时重测。 */
  anchorElement: HTMLElement
  /** 折叠轨列宽：按钮在轨道里水平居中，用它从按钮中心反推出轨道边缘。 */
  railWidth: number
  /** 轨道在窗口哪一侧：左轨卡片向右展开，右轨卡片向左展开。 */
  side: 'left' | 'right'
  title: string
  width?: number
  maxHeight?: number
  /** 展开按钮（把布局恢复成展开态）；不传则不渲染该入口。 */
  expandLabel?: string
  onExpand?: () => void
  /** 标题栏额外动作（如刷新、新建）。 */
  actions?: ReactNode
  onClose: () => void
  children: ReactNode
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

type CardActionButtonProps = {
  label: string
  onClick: () => void
  children: ReactNode
}

function CardActionButton({ label, onClick, children }: CardActionButtonProps) {
  return (
    <button type="button" onClick={onClick} title={label} aria-label={label} className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
      {children}
    </button>
  )
}

/**
 * 折叠轨浮层卡片壳：侧栏收起后由轨道按钮唤出，卡片内容是原本展开态侧栏的信息本体。
 * 位置按触发按钮的视口矩形贴着轨道（左右自适应），Escape / 外部点击关闭，触发按钮自身走 toggle。
 * 与 code 页文件树卡同款质感：popover 背景 + 半透明模糊 + 分离阴影。
 */
export function CollapsedSidebarCard({ anchorElement, railWidth, side, title, width = 320, maxHeight = 520, expandLabel, onExpand, actions, onClose, children }: CollapsedSidebarCardProps) {
  const { t } = useI18n()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [anchorRect, setAnchorRect] = useState<DOMRect>(() => anchorElement.getBoundingClientRect())

  useLayoutEffect(() => {
    const measure = () => setAnchorRect(anchorElement.getBoundingClientRect())
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [anchorElement])

  // 右键菜单 / 级联菜单打开期间忽略 Escape 与外部点击，菜单自身关闭时不连带关闭卡片。
  const isContextMenuActive = () => Boolean(document.querySelector('[data-context-cascader-overlay]'))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isContextMenuActive()) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (cardRef.current?.contains(target)) return
      // 触发按钮自己负责 toggle 关闭，不能被外部点击先关一次。
      if (anchorElement.contains(target)) return
      if (target instanceof Element && target.closest('[data-context-cascader-overlay]')) return
      onClose()
    }
    // 延迟挂载：打开卡片的那次 pointerdown 尚未结束，避免「打开即关」。
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [anchorElement, onClose])

  const cardHeight = Math.min(maxHeight, Math.max(0, window.innerHeight - VIEWPORT_PADDING * 2))
  const railCenter = (anchorRect.left + anchorRect.right) / 2
  const preferredLeft = side === 'left' ? railCenter + railWidth / 2 + CARD_GAP : railCenter - railWidth / 2 - CARD_GAP - width
  const left = clamp(preferredLeft, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, window.innerWidth - width - VIEWPORT_PADDING))
  const top = clamp(anchorRect.top, VIEWPORT_PADDING, Math.max(VIEWPORT_PADDING, window.innerHeight - cardHeight - VIEWPORT_PADDING))

  return createPortal(
    <div ref={cardRef} role="dialog" aria-label={title} className="fixed z-[45] flex flex-col overflow-hidden rounded-[18px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)] backdrop-blur-md" style={{ left, top, width, height: cardHeight }}>
      <div className="flex min-h-8 items-center justify-between gap-2 pb-1 pl-3 pr-1.5 pt-1">
        <span className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{title}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          {actions}
          {onExpand && expandLabel ? (
            <CardActionButton label={expandLabel} onClick={onExpand}>
              <Maximize2 className="h-3.5 w-3.5" />
            </CardActionButton>
          ) : null}
          <CardActionButton label={t('common.close')} onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </CardActionButton>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-1 pb-1.5">{children}</div>
    </div>,
    document.body,
  )
}
