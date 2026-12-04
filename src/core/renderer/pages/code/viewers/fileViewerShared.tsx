import { Ellipsis, ExternalLink, Maximize2, Minimize2, RefreshCw } from 'lucide-react'
import { Children, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { resolveDropdownZIndex } from '../../../components/ui/dropdown'
import { Tooltip } from '../../../components/ui/tooltip'
import { useI18n } from '../../../i18n'

const TOOLBAR_GAP = 8
const TOOLBAR_TITLE_MIN_WIDTH = 48
const TOOLBAR_ACTION_GAP = 6
const ACTIONS_CARD_WIDTH = 240

type PreviewMouseGestureMessage = {
  type: 'preview:mouse-gesture'
  eventType: 'mousedown' | 'mousemove' | 'mouseup' | 'contextmenu'
  clientX: number
  clientY: number
  button: number
  buttons: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
}

export function dispatchPreviewMouseGesture(message: Partial<PreviewMouseGestureMessage> | null, bounds: DOMRect): void {
  if (
    !message ||
    message.type !== 'preview:mouse-gesture' ||
    typeof message.eventType !== 'string' ||
    !['mousedown', 'mousemove', 'mouseup', 'contextmenu'].includes(message.eventType) ||
    typeof message.clientX !== 'number' ||
    typeof message.clientY !== 'number' ||
    typeof message.button !== 'number' ||
    typeof message.buttons !== 'number'
  )
    return

  const eventInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: bounds.left + message.clientX,
    clientY: bounds.top + message.clientY,
    button: message.button,
    buttons: message.buttons,
    ctrlKey: Boolean(message.ctrlKey),
    metaKey: Boolean(message.metaKey),
    shiftKey: Boolean(message.shiftKey),
    altKey: Boolean(message.altKey),
  }

  // A plain left click inside a preview becomes a host `pointerdown` so that
  // outside-close listeners (context menu cards, popovers) react to it; the
  // right-button sequence keeps its original types for the gesture navigator.
  document.dispatchEvent(message.eventType === 'mousedown' && message.button === 0 ? new PointerEvent('pointerdown', eventInit) : new MouseEvent(message.eventType, eventInit))
}

/**
 * Iframes have their own event document, so right-drag events never reach the
 * app-level gesture navigator. Preview pages forward the raw mouse sequence via
 * postMessage; re-dispatching it here keeps their coordinates in the host window.
 */
export function usePreviewIframeMouseGestureBridge(iframeRef: RefObject<HTMLIFrameElement | null>, enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const message = event.data as Partial<PreviewMouseGestureMessage> | null
      const bounds = iframeRef.current.getBoundingClientRect()
      dispatchPreviewMouseGesture(message, bounds)
    }

    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [enabled, iframeRef])
}

type FileViewerShellProps = {
  title?: string
  actions?: ReactNode
  children: ReactNode
  /** Whether the toolbar should show the enter/exit fullscreen toggle (default true). */
  canFullscreen?: boolean
  isFullscreen?: boolean
  onFullscreenChange?: (isFullscreen: boolean) => void
}

/**
 * Shared shell for every non-text file preview: a compact toolbar (title + actions)
 * and a scrollable/fillable frame that hosts the actual viewer content.
 *
 * Fullscreen keeps the viewer node exactly where it is and simply applies
 * `position: fixed; inset: 0` to the shell itself — no portal, no DOM reparenting.
 * Reparenting the frame (the previous approach) forces Chromium to reload any
 * iframe/webview inside it, so HTML and PDF previews were rendered from scratch
 * on every toggle. The editor pane sits inside `.surface-card` (backdrop-filter),
 * which becomes the containing block for `position: fixed`; while fullscreen is
 * active we neutralize such properties on the ancestor chain and restore them on
 * exit, so the fixed layer covers the whole window. The fullscreen layer is
 * opaque, so the temporarily lost blur on ancestors is never visible.
 */
const FULLSCREEN_BLOCKING_PROPS = ['transform', 'translate', 'rotate', 'scale', 'filter', 'backdrop-filter', 'perspective', 'contain', 'will-change', 'content-visibility'] as const

export function FileViewerShell({ title, actions, children, canFullscreen = true, isFullscreen: controlledFullscreen, onFullscreenChange }: FileViewerShellProps) {
  const { t } = useI18n()
  const location = useLocation()
  const [uncontrolledFullscreen, setUncontrolledFullscreen] = useState(false)
  const isFullscreen = controlledFullscreen ?? uncontrolledFullscreen
  const viewerRef = useRef<HTMLDivElement>(null)

  // Collapse the overlay when the route changes while fullscreen (e.g. the code
  // pane stays mounted across pane switches, so a leftover fixed layer would
  // otherwise stay on top of the whole window). Tracking the entry path instead
  // of hardcoding the code route keeps fullscreen usable in other hosts such as
  // the agent right-rail file preview.
  const fullscreenEntryPathRef = useRef<string | null>(null)
  useEffect(() => {
    if (!isFullscreen) {
      fullscreenEntryPathRef.current = null
      return
    }
    if (fullscreenEntryPathRef.current === null) {
      fullscreenEntryPathRef.current = location.pathname
      return
    }
    if (location.pathname === fullscreenEntryPathRef.current) return
    setUncontrolledFullscreen(false)
    onFullscreenChange?.(false)
  }, [location.pathname, isFullscreen, onFullscreenChange])

  useEffect(() => {
    if (!isFullscreen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setUncontrolledFullscreen(false)
      onFullscreenChange?.(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [isFullscreen, onFullscreenChange])

  useEffect(() => {
    onFullscreenChange?.(isFullscreen)
  }, [isFullscreen, onFullscreenChange])

  // `backdrop-filter` / `transform` / ... on ancestors turns them into the
  // containing block for `position: fixed` and would trap the fullscreen layer
  // inside the editor pane. Neutralize those while fullscreen, restore on exit.
  useLayoutEffect(() => {
    if (!isFullscreen) return
    const viewer = viewerRef.current
    if (!viewer) return
    const restores: Array<() => void> = []
    let el = viewer.parentElement
    while (el && el !== document.body) {
      const target = el as HTMLElement
      const computed = window.getComputedStyle(target)
      for (const prop of FULLSCREEN_BLOCKING_PROPS) {
        const value = computed.getPropertyValue(prop)
        if (!value || value === 'none' || value === 'auto' || value === 'visible') continue
        const inlineValue = target.style.getPropertyValue(prop)
        const inlinePriority = target.style.getPropertyPriority(prop)
        target.style.setProperty(prop, 'none', 'important')
        restores.push(() => {
          if (inlineValue) target.style.setProperty(prop, inlineValue, inlinePriority)
          else target.style.removeProperty(prop)
        })
      }
      el = el.parentElement
    }
    return () => {
      for (const restore of restores) restore()
    }
  }, [isFullscreen])

  const fullscreenLabel = isFullscreen ? t('codeWorkspace.previewExitFullscreen') : t('codeWorkspace.previewEnterFullscreen')
  const toggleFullscreen = () => {
    const nextFullscreen = !isFullscreen
    setUncontrolledFullscreen(nextFullscreen)
    onFullscreenChange?.(nextFullscreen)
  }

  const toolbarRef = useRef<HTMLDivElement>(null)
  const visibleItemsRef = useRef<HTMLDivElement>(null)
  const hiddenItemsRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const fullscreenRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const [fitCount, setFitCount] = useState(0)
  const [actionsCardOpen, setActionsCardOpen] = useState(false)
  const [cardLayout, setCardLayout] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null)
  const [, bumpLayout] = useState(0)

  const items = Children.toArray(actions)
  const visibleCount = Math.min(fitCount, items.length)
  const hasMore = visibleCount < items.length
  const actionsCardVisible = actionsCardOpen && hasMore

  useEffect(() => {
    if (!hasMore) setActionsCardOpen(false)
  }, [hasMore])

  // 头部放得下多少按钮就放多少，剩下的收进「更多」悬浮卡片。
  useLayoutEffect(() => {
    if (actionsCardVisible) return
    const toolbar = toolbarRef.current
    if (!toolbar) return
    const widths: number[] = []
    for (let index = 0; index < items.length; index += 1) {
      const inVisibleRow = index < visibleCount
      const container = inVisibleRow ? visibleItemsRef.current : hiddenItemsRef.current
      const element = container?.children[inVisibleRow ? index : index - visibleCount] as HTMLElement | undefined
      const width = element?.getBoundingClientRect().width ?? 0
      if (width <= 0) return
      widths.push(width)
    }
    const style = window.getComputedStyle(toolbar)
    const innerWidth = toolbar.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)
    const moreWidth = moreButtonRef.current?.getBoundingClientRect().width || 26
    const fullscreenWidth = canFullscreen ? fullscreenRef.current?.getBoundingClientRect().width || 26 : 0
    const budget = innerWidth - (title ? TOOLBAR_TITLE_MIN_WIDTH + TOOLBAR_GAP : 0)
    const clusterWidth = (count: number, withMore: boolean) => {
      let total = 0
      for (let index = 0; index < count; index += 1) total += widths[index] + TOOLBAR_ACTION_GAP
      if (withMore) total += moreWidth + TOOLBAR_ACTION_GAP
      if (canFullscreen) total += fullscreenWidth + TOOLBAR_ACTION_GAP
      return total
    }
    let next = items.length
    if (clusterWidth(items.length, false) > budget) {
      next = 0
      for (let count = items.length - 1; count >= 0; count -= 1) {
        if (clusterWidth(count, true) <= budget) {
          next = count
          break
        }
      }
    }
    if (next !== fitCount) setFitCount(next)
  })

  // 拖动改宽时宽度变化不会触发重渲染，用 ResizeObserver 推一次重新测量。
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return
    let lastWidth = toolbar.clientWidth
    const observer = new ResizeObserver(() => {
      if (toolbar.clientWidth === lastWidth) return
      lastWidth = toolbar.clientWidth
      bumpLayout((value) => value + 1)
    })
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!actionsCardVisible) {
      setCardLayout(null)
      return
    }
    const trigger = moreButtonRef.current
    if (!trigger) return
    const update = () => {
      const rect = trigger.getBoundingClientRect()
      const width = Math.min(ACTIONS_CARD_WIDTH, window.innerWidth - TOOLBAR_GAP * 2)
      const left = Math.min(Math.max(TOOLBAR_GAP, rect.right - width), window.innerWidth - width - TOOLBAR_GAP)
      const top = rect.bottom + 6
      const maxHeight = Math.max(120, window.innerHeight - top - TOOLBAR_GAP)
      setCardLayout((previous) => (previous && previous.top === top && previous.left === left && previous.width === width && previous.maxHeight === maxHeight ? previous : { top, left, width, maxHeight }))
    }
    update()
    const frame = window.requestAnimationFrame(update)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [actionsCardVisible])

  useEffect(() => {
    if (!actionsCardVisible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setActionsCardOpen(false)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [actionsCardVisible])

  // 点卡片外部（含头部其它操作）即收起；卡片里嵌套的浮层（URL 弹层、截图表单）不算外部。
  useEffect(() => {
    if (!actionsCardVisible) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (cardRef.current?.contains(target) || moreButtonRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('[data-floating-layer]')) return
      setActionsCardOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [actionsCardVisible])

  return (
    <div ref={viewerRef} className={`code-file-viewer ${isFullscreen ? 'code-file-viewer--fullscreen' : ''}`}>
      <div ref={toolbarRef} className="code-file-viewer-toolbar">
        {title ? (
          <span className="min-w-0 flex-1 truncate text-[11px] text-[color:var(--color-muted-foreground)]" title={title}>
            {title}
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <div ref={visibleItemsRef} className="flex items-center gap-1.5">
            {items.slice(0, visibleCount).map((item, index) => (
              <span key={index} className="flex shrink-0 items-center">
                {item}
              </span>
            ))}
          </div>
          {hasMore ? (
            <Tooltip content={t('codeWorkspace.previewMoreActions')} interactive={false}>
              <button ref={moreButtonRef} type="button" aria-expanded={actionsCardVisible} aria-label={t('codeWorkspace.previewMoreActions')} className={`code-file-viewer-fullscreen-btn ${actionsCardVisible ? 'is-active' : ''}`} onClick={() => setActionsCardOpen((open) => !open)}>
                <Ellipsis className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          ) : null}
          {canFullscreen ? (
            <Tooltip content={fullscreenLabel} interactive={false}>
              <button ref={fullscreenRef} type="button" className="code-file-viewer-fullscreen-btn" onClick={toggleFullscreen}>
                {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>
            </Tooltip>
          ) : null}
        </div>
        {hasMore && !actionsCardVisible ? (
          <div ref={hiddenItemsRef} className="code-file-viewer-actions-measure" aria-hidden="true">
            {items.slice(visibleCount).map((item, index) => (
              <span key={index} className="flex shrink-0 items-center">
                {item}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {actionsCardVisible
        ? createPortal(
            <div ref={cardRef} className="code-file-viewer-actions-card" style={{ top: cardLayout?.top ?? 0, left: cardLayout?.left ?? 0, width: cardLayout?.width ?? ACTIONS_CARD_WIDTH, maxHeight: cardLayout?.maxHeight ?? 320, visibility: cardLayout ? 'visible' : 'hidden', zIndex: resolveDropdownZIndex() }}>
              {items.slice(visibleCount).map((item, index) => (
                <span key={index} className="flex shrink-0 items-center">
                  {item}
                </span>
              ))}
            </div>,
            document.body,
          )
        : null}
      <div className="code-file-viewer-frame">{children}</div>
    </div>
  )
}

type FileViewerOpenButtonProps =
  | {
      projectPath: string
      relativePath: string
      filePath?: undefined
      iconOnly?: boolean
    }
  | {
      /** 全局文件预览（/preview）里的绝对路径：不在项目根目录内，直接交给系统打开。 */
      filePath: string
      projectPath?: undefined
      relativePath?: undefined
      iconOnly?: boolean
    }

/**
 * Opens the underlying project file with the system default application.
 * On failure a restrained inline error is shown next to the button.
 */
export function FileViewerOpenButton(props: FileViewerOpenButtonProps) {
  const { t } = useI18n()
  const { iconOnly = false } = props
  const displayPath = props.filePath ?? props.relativePath
  const [error, setError] = useState<string | null>(null)

  const handleOpen = async () => {
    setError(null)
    if (props.filePath) {
      const ok = await window.electronAPI.openFilePreviewInSystem(props.filePath)
      if (!ok) {
        const message = t('codeWorkspace.previewOpenFailed')
        setError(message)
        console.warn(`[file-preview] failed to open "${displayPath}" with system app: ${message}`)
      }
      return
    }
    const result = await window.electronAPI.openProjectFilePath(props.projectPath ?? '', props.relativePath ?? '')
    if (!result.ok) {
      const message = result.error || t('codeWorkspace.previewOpenFailed')
      setError(message)
      console.warn(`[file-preview] failed to open "${displayPath}" with system app: ${message}`)
    }
  }

  return (
    <>
      {iconOnly ? (
        <Tooltip content={t('codeWorkspace.previewOpenInSystem')} interactive={false} delayMs={80}>
          <button
            type="button"
            aria-label={t('codeWorkspace.previewOpenInSystem')}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={() => {
              void handleOpen()
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      ) : (
        <Tooltip content={t('codeWorkspace.previewOpenInSystem')} interactive={false}>
          <button
            type="button"
            className="code-editor-preview-mode-btn inline-flex items-center gap-1.5"
            onClick={() => {
              void handleOpen()
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>{t('codeWorkspace.previewOpenInSystem')}</span>
          </button>
        </Tooltip>
      )}
      {error ? <span className="code-file-viewer-error">{error}</span> : null}
    </>
  )
}

type FileViewerStateProps = {
  loading?: boolean
  error?: string
}

/** Lightweight loading / error placeholder rendered inside the viewer frame. */
export function FileViewerState({ loading, error }: FileViewerStateProps) {
  const { t } = useI18n()
  if (loading) {
    return (
      <div className="code-file-viewer-loading">
        <RefreshCw className="h-5 w-5 animate-spin" />
        <span>{t('common.loading')}</span>
      </div>
    )
  }
  if (error) {
    return <div className="code-file-viewer-error">{error}</div>
  }
  return null
}
