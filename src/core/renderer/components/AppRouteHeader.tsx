import { ChevronDown, ChevronLeft } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppHeaderPortal, AppHeaderSlotTarget } from '../app/AppHeaderSlots'
import { useWindowDrag } from '../app/useWindowDrag'
import { useI18n } from '../i18n'
import { Tooltip } from './ui/tooltip'

/** 居中内容与右端操作之间至少保留的间距，小于它即视为将要重叠。 */
const CARD_PANEL_GAP = 8

export type AppRouteCardContent = {
  /** 卡片左侧面板：页面常驻输入（如搜索）。 */
  start?: ReactNode
  /** 卡片中间面板：常驻输入等居中内容（绝对居中）。 */
  center?: ReactNode
  /** 卡片右面板：页面操作。 */
  end?: ReactNode
}

type AppRouteHeaderProps = {
  title: string
  /** 标题悬浮提示（项目页传绝对路径）；缺省用标题名。 */
  titleTooltip?: string
  /** 标题旁的状态徽标（如运行状态、未保存）。 */
  titleBadge?: ReactNode
  /** 标题前的路由图标。 */
  icon?: ReactNode
  onBack?: () => void
  backLabel?: string
  /** 下拉卡的无障碍标签。 */
  cardLabel?: string
  /** 下拉卡展开状态；传入后由调用方控制开合。 */
  cardOpen?: boolean
  /** 下拉卡开合状态变化回调（受控模式）。 */
  onCardOpenChange?: (open: boolean) => void
  /** 下拉卡内容；返回空内容时不渲染卡片与下拉触发。 */
  renderCard?: (close: () => void) => AppRouteCardContent | null
  /** 常驻模式：卡片始终展开且不响应收起（不遮挡内容的页面可用，如首页）。 */
  persistent?: boolean
}

/**
 * 应用级路由头部：身份区 portal 到窗口标题栏，页面操作收进标题下方的
 * 悬浮卡，所有路由共用同一套 36px 头部高度与展开/收起语义。
 */
export function AppRouteHeader({ title, titleTooltip, titleBadge, icon, onBack, backLabel, cardLabel, cardOpen, onCardOpenChange, renderCard, persistent = false }: AppRouteHeaderProps) {
  const { t } = useI18n()
  const resolvedBackLabel = backLabel ?? t('common.back')
  const resolvedCardLabel = cardLabel ?? t('common.projectActions')
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = cardOpen !== undefined
  const open = persistent || (isControlled ? cardOpen : uncontrolledOpen)
  const setOpen = useCallback(
    (next: boolean) => {
      if (isControlled) onCardOpenChange?.(next)
      else setUncontrolledOpen(next)
    },
    [isControlled, onCardOpenChange],
  )
  const cardId = useId()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const { onPointerDown: onHeaderPointerDown, onDoubleClick: onHeaderDoubleClick } = useWindowDrag()
  const closeCard = useCallback(() => setOpen(false), [setOpen])
  const card = renderCard?.(closeCard) ?? null
  const hasCard = Boolean(card?.start || card?.center || card?.end)

  // 点击卡片以外的区域、再点触发按钮或按 Esc 时立即关闭。
  // 卡片内动作弹出的浮层（链接列表、文件快取等）用 portal 挂在 body 上，且只拦截
  // pointerdown，所以这里同样用 pointerdown 判定，避免浮层内点击时先卸载头部卡片。
  useEffect(() => {
    if (!open || persistent) return

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 焦点在 body 上的浮层（如链接搜索框）时，Esc 先交给浮层自己处理。
      const active = document.activeElement
      const root = document.getElementById('root')
      if (active instanceof HTMLElement && active !== document.body && root && !root.contains(active) && !cardRef.current?.contains(active) && !triggerRef.current?.contains(active)) {
        return
      }
      setOpen(false)
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (cardRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }

    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, persistent, setOpen])

  // 悬浮打开后，指针在卡片里（含面板间空隙）或窗口上部 2/5（悬浮区）内都不进入
  // 关闭计时；移出后停留超过 1 秒才自动收起。计时器到点时按指针当前位置再判一次，
  // 期间回到卡片、悬浮区或卡片弹出的浮层（快捷卡、下拉菜单等）上即取消关闭。
  const hoverArmedRef = useRef(false)
  const hoverPointRef = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    hoverArmedRef.current = false
    if (!open || persistent) return

    let closeTimer: ReturnType<typeof setTimeout> | null = null
    const clearCloseTimer = () => {
      if (!closeTimer) return
      clearTimeout(closeTimer)
      closeTimer = null
    }

    // 卡片优先：指针在卡片区（含面板间空隙）里就永不进入关闭判定，与所在高度无关。
    // 卡片容器是 pointer-events:none，只能按坐标矩形判断，看事件目标会漏掉面板间空隙。
    const isPointInCard = (x: number, y: number) => {
      const cardRoot = cardRef.current
      if (!cardRoot) return false
      const rect = cardRoot.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top - 4 && y <= rect.bottom + 4
    }

    const isInsideHoverZone = (x: number, y: number, target?: EventTarget | null) => {
      if (isPointInCard(x, y)) return true
      // 窗口上部 2/5 视为悬浮区：指针在这里面时不启动自动收起计时。
      if (y <= (window.innerHeight * 2) / 5) return true
      // 卡片弹出的 body 浮层（快捷卡、搜索/下拉等）可能伸到 2/5 以下，必须带
      // data-app-route-card-extension 才能被认作卡片的一部分；新增头部弹层时不要漏标记。
      return target instanceof Element && Boolean(target.closest('[data-app-route-card-extension], [role="menu"], [role="listbox"]'))
    }

    const onPointerMove = (event: PointerEvent) => {
      hoverPointRef.current = { x: event.clientX, y: event.clientY }
      if (isInsideHoverZone(event.clientX, event.clientY, event.target)) {
        hoverArmedRef.current = true
        clearCloseTimer()
        return
      }
      // 指针从未进入过悬浮区时不计时：避免键盘打开（如 Ctrl+K）后被一次误移就关掉。
      if (!hoverArmedRef.current || closeTimer) return
      closeTimer = setTimeout(() => {
        closeTimer = null
        // 到点时按指针当前实际位置再判一次，避免计时期间指针已回到卡片/悬浮区仍被关闭。
        const point = hoverPointRef.current
        if (point && isInsideHoverZone(point.x, point.y, document.elementFromPoint(point.x, point.y))) return
        setOpen(false)
      }, 1000)
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    return () => {
      clearCloseTimer()
      window.removeEventListener('pointermove', onPointerMove)
    }
  }, [open, persistent, setOpen])

  // 居中内容与左右两端浮层将要重叠时收起按钮文字（图标与 tooltip 保留）。
  // 测量时先临时显示文字再比较，避免“隐藏文字后不再重叠、又显示回去”的抖动。
  useLayoutEffect(() => {
    if (!open) return
    const root = cardRef.current
    if (!root) return

    const measure = () => {
      const center = root.querySelector<HTMLElement>('[data-card-panel="center"]')
      if (!center) return
      root.classList.add('app-route-card--measuring')
      const centerRect = center.getBoundingClientRect()
      const startRect = root.querySelector<HTMLElement>('[data-card-panel="start"]')?.getBoundingClientRect()
      const endRect = root.querySelector<HTMLElement>('[data-card-panel="end"]')?.getBoundingClientRect()
      root.classList.remove('app-route-card--measuring')
      const overlaps = centerRect.width > 0 && ((startRect !== undefined && startRect.width > 0 && startRect.right + CARD_PANEL_GAP > centerRect.left) || (endRect !== undefined && endRect.width > 0 && centerRect.right + CARD_PANEL_GAP > endRect.left))
      root.dataset.cardOverlap = overlaps ? 'true' : 'false'
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    for (const panel of root.querySelectorAll('[data-card-panel]')) observer.observe(panel)
    return () => observer.disconnect()
  })

  return (
    <>
      <AppHeaderPortal slot="identity">
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch" onPointerDown={onHeaderPointerDown} onDoubleClick={onHeaderDoubleClick}>
          {onBack && (
            <button
              type="button"
              aria-label={resolvedBackLabel}
              title={resolvedBackLabel}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onBack}
            >
              <ChevronLeft className="h-[18px] w-[18px]" strokeWidth={1.8} />
            </button>
          )}

          {icon}

          <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch" onMouseEnter={hasCard && !persistent ? () => setOpen(true) : undefined}>
            <h1 className="min-w-0 max-w-[200px] truncate text-[13px] font-semibold tracking-[-0.01em] text-[color:var(--color-foreground)]" title={titleTooltip ? undefined : title}>
              {titleTooltip ? (
                <Tooltip content={titleTooltip} side="bottom" className="block min-w-0">
                  <span className="block truncate">{title}</span>
                </Tooltip>
              ) : (
                title
              )}
            </h1>
            {titleBadge}
            <AppHeaderSlotTarget slot="meta" className="window-titlebar__meta" />
            {hasCard && !persistent && (
              <button
                ref={triggerRef}
                type="button"
                className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] ${
                  open ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)]'
                }`}
                aria-label={resolvedCardLabel}
                aria-expanded={open}
                aria-controls={cardId}
                title={resolvedCardLabel}
                onClick={() => setOpen(!open)}
              >
                <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-150 ${open ? 'rotate-180' : ''}`} strokeWidth={1.9} />
              </button>
            )}
          </div>
        </div>
      </AppHeaderPortal>

      {hasCard &&
        open &&
        createPortal(
          <div id={cardId} ref={cardRef} role="region" aria-label={resolvedCardLabel} className="app-route-card">
            <div className="app-route-card__panel app-route-card__panel--start" data-card-panel="start">
              {card?.start}
            </div>
            <div className="app-route-card__panel app-route-card__panel--center" data-card-panel="center">
              {card?.center}
            </div>
            <div className="app-route-card__panel app-route-card__panel--end" data-card-panel="end">
              {card?.end}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
