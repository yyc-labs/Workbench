import { ArrowLeft, ArrowRight, Globe, PanelRight, PictureInPicture2, Plus, RotateCw, X } from 'lucide-react'
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import {
  type BrowserPanelEdge,
  type BrowserPanelGuestDragState,
  type BrowserPanelMode,
  type BrowserPanelRect,
  type BrowserPanelResizeEdge,
  browserTabLabel,
  clampBrowserPanelDockWidth,
  defaultBrowserPanelFloatRect,
  normalizeBrowserUrlInput,
  resizeBrowserPanelFloatRect,
  snapBrowserPanelFloatRect,
  stepBrowserPanelGuestDrag,
} from '../../lib/browserPanelModel'
import { readBrowserPanelViewport } from '../../lib/browserPanelViewport'
import type { PreviewMouseGestureMessage } from '../../lib/previewMouseGesture'
import { useAppStore } from '../../stores/appStore'
import { ContextCascader, type ContextCascaderSection } from '../ui/ContextCascader'
import { BrowserPanelGuest, type BrowserPanelNavCommand, type BrowserPanelNavigateState, type BrowserPanelWebviewElement } from './BrowserPanelGuest'

/**
 * 内置浏览器面板（App 壳层全局一层）。
 *
 * 两种形态共用一个 DOM 节点（只换定位方式，绝不换父节点）：
 * - docked：贴住页面第三列槽位（`dockRect` 是槽位的视口矩形），宽度可拖；
 * - floating：悬浮在页面上，可拖动标题区、四边可拉伸、右键切换贴边方向；
 *   上边界停在应用窗口头部（`.window-titlebar`）下沿，永远不会盖住 header。
 * 这样在任意页面之间切换、或在第三列/悬浮之间切换时，webview 都不会重载。
 */

export interface BrowserPanelProps {
  projectId: string
  visible: boolean
  mode: BrowserPanelMode
  dockWidth: number
  floatRect: BrowserPanelRect
  /** 页面第三列槽位的视口矩形；只有停靠形态才会用到。 */
  dockRect: BrowserPanelRect | null
  /** 当前页面能不能停靠（无槽位时只能悬浮）。 */
  canDock: boolean
  /** 停靠槽位处于零间距布局：只保留外侧圆角。 */
  dockFlush: boolean
  onSetMode: (mode: BrowserPanelMode) => void
  onSetDockWidth: (width: number) => void
  onSetFloatRect: (rect: BrowserPanelRect) => void
  /** 收起面板（Ctrl+B / 关闭按钮）。 */
  onClose: () => void
}

const RESIZE_STRIP = 8

type DragState = { pointerX: number; pointerY: number; startRect: BrowserPanelRect; frameId: number }

/** 空态里的「最近访问」：点击打开，悬停显示删除按钮（单条移除，不动已打开的标签）。 */
function BrowserPanelHistoryList({ entries, onOpen, onRemove }: { entries: string[]; onOpen: (url: string) => void; onRemove: (url: string) => void }) {
  const { t } = useI18n()
  if (entries.length === 0) return null
  return (
    <div className="browser-panel-history">
      <p className="browser-panel-history-title">{t('codeWorkspace.browserPanelRecent')}</p>
      {entries.slice(0, 6).map((entry) => (
        <div key={entry} className="browser-panel-history-row">
          <button type="button" className="browser-panel-history-item" onClick={() => onOpen(entry)} title={entry}>
            {entry}
          </button>
          <button type="button" className="browser-panel-history-remove" onClick={() => onRemove(entry)} title={t('codeWorkspace.browserPanelRemoveHistory')} aria-label={t('codeWorkspace.browserPanelRemoveHistory')}>
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  )
}

/** 悬浮形态的四边拉伸命中区。 */
const FLOAT_RESIZE_EDGES: BrowserPanelResizeEdge[] = ['left', 'right', 'top', 'bottom']

function edgeStyle(edge: BrowserPanelResizeEdge): CSSProperties {
  // 命中区必须落在面板内部：面板 overflow: hidden，负偏移会被裁掉。
  switch (edge) {
    case 'left':
      return { left: 0, top: 0, bottom: 0, width: RESIZE_STRIP, cursor: 'col-resize' }
    case 'right':
      return { right: 0, top: 0, bottom: 0, width: RESIZE_STRIP, cursor: 'col-resize' }
    case 'top':
      return { top: 0, left: 0, right: 0, height: RESIZE_STRIP, cursor: 'row-resize' }
    case 'bottom':
      return { bottom: 0, left: 0, right: 0, height: RESIZE_STRIP, cursor: 'row-resize' }
  }
}

export function BrowserPanel({ projectId, visible, mode, dockWidth, floatRect, dockRect, canDock, dockFlush, onSetMode, onSetDockWidth, onSetFloatRect, onClose }: BrowserPanelProps) {
  const { t } = useI18n()
  const tabs = useAppStore((s) => s.browserPanelTabs)
  const activeTabId = useAppStore((s) => s.browserPanelActiveTabId)
  const history = useAppStore((s) => s.browserPanelHistory)
  const removeHistoryEntry = useAppStore((s) => s.removeBrowserPanelHistoryEntry)
  const setActiveTab = useAppStore((s) => s.setActiveBrowserPanelTab)
  const closeTab = useAppStore((s) => s.closeBrowserPanelTab)
  const openTab = useAppStore((s) => s.openBrowserPanelTab)
  const openUrl = useAppStore((s) => s.openBrowserUrlInPanel)
  const updateTab = useAppStore((s) => s.updateBrowserPanelTab)

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? null
  const panelRef = useRef<HTMLDivElement | null>(null)
  const webviewsRef = useRef(new Map<string, BrowserPanelWebviewElement>())
  const [navStates, setNavStates] = useState<Record<string, BrowserPanelNavigateState>>({})
  const [navCommands, setNavCommands] = useState<Record<string, BrowserPanelNavCommand>>({})
  const [addressDraft, setAddressDraft] = useState('')
  const [addressFocused, setAddressFocused] = useState(false)
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const resizeRef = useRef<{ pointerX: number; pointerY: number; startRect: BrowserPanelRect; edge: BrowserPanelResizeEdge; frameId: number } | null>(null)
  const dockResizeRef = useRef<{ pointerX: number; startWidth: number; frameId: number } | null>(null)
  // 面板页面（webview）里的 Ctrl/Cmd+右键拖动：状态机在 lib/browserPanelModel，这里只管写回几何。
  const guestDragRef = useRef<BrowserPanelGuestDragState | null>(null)
  const guestDragFrameRef = useRef<number | null>(null)
  const guestDragRectRef = useRef<BrowserPanelRect | null>(null)
  const floatRectRef = useRef(floatRect)
  const commandSeqRef = useRef(0)

  useEffect(() => {
    floatRectRef.current = floatRect
  }, [floatRect])

  // 收起面板 / 切项目时清掉地址栏草稿，避免把上一个项目的地址带进来。
  useEffect(() => {
    if (!visible) {
      setAddressDraft('')
      setMenuPosition(null)
    }
  }, [visible])

  useEffect(() => {
    setAddressDraft('')
  }, [projectId])

  const activeUrl = activeTab?.url ?? ''
  useEffect(() => {
    if (addressFocused) return
    setAddressDraft(activeUrl)
  }, [activeUrl, addressFocused])

  useEffect(() => {
    return () => {
      if (dragRef.current) window.cancelAnimationFrame(dragRef.current.frameId)
      if (resizeRef.current) window.cancelAnimationFrame(resizeRef.current.frameId)
      if (dockResizeRef.current) window.cancelAnimationFrame(dockResizeRef.current.frameId)
      if (guestDragFrameRef.current !== null) window.cancelAnimationFrame(guestDragFrameRef.current)
      guestDragFrameRef.current = null
      guestDragRectRef.current = null
      guestDragRef.current = null
    }
  }, [])

  const issueNavigate = useCallback((tabId: string, url: string, navMode: 'navigate' | 'reload' = 'navigate') => {
    commandSeqRef.current += 1
    setNavCommands((prev) => ({ ...prev, [tabId]: { seq: commandSeqRef.current, url, mode: navMode } }))
  }, [])

  const handleRegister = useCallback((tabId: string, webview: BrowserPanelWebviewElement | null) => {
    if (webview) webviewsRef.current.set(tabId, webview)
    else webviewsRef.current.delete(tabId)
  }, [])

  const handleNavigate = useCallback(
    (tabId: string, url: string, options: { recordHistory: boolean }) => {
      if (!url || url === 'about:blank') return
      updateTab(tabId, { url }, options)
    },
    [updateTab],
  )

  const handleTitle = useCallback(
    (tabId: string, title: string) => {
      updateTab(tabId, { title })
    },
    [updateTab],
  )

  const handleNavigateState = useCallback((tabId: string, state: BrowserPanelNavigateState) => {
    setNavStates((prev) => {
      const current = prev[tabId]
      if (current && current.canGoBack === state.canGoBack && current.canGoForward === state.canGoForward && current.url === state.url) return prev
      return { ...prev, [tabId]: state }
    })
  }, [])

  const activeNavState = activeTab ? navStates[activeTab.id] : undefined
  const canGoBack = Boolean(activeNavState?.canGoBack)
  const canGoForward = Boolean(activeNavState?.canGoForward)

  const submitAddress = useCallback(() => {
    const normalized = normalizeBrowserUrlInput(addressDraft)
    if (!normalized) return
    // 空白标签（还没 guest）：走 openUrl 写入地址后由 tab.url 建立 guest；
    // 已有 guest 的标签：发导航指令，不重建 webview。
    if (!activeTab || !activeTab.url) {
      openUrl(normalized)
      return
    }
    updateTab(activeTab.id, { url: normalized })
    issueNavigate(activeTab.id, normalized)
  }, [activeTab, addressDraft, issueNavigate, openUrl, updateTab])

  const handleReload = useCallback(() => {
    if (!activeTab) return
    const current = webviewsRef.current.get(activeTab.id)
    if (!current) return
    issueNavigate(activeTab.id, activeUrl, 'reload')
  }, [activeTab, activeUrl, issueNavigate])

  const handleBack = useCallback(() => webviewsRef.current.get(activeTab?.id ?? '')?.goBack(), [activeTab])
  const handleForward = useCallback(() => webviewsRef.current.get(activeTab?.id ?? '')?.goForward(), [activeTab])

  // ── 悬浮拖动：标题区按下即进入自由拖动，按视口钳制（由调用方 model 保证）。 ──
  const handleHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (mode !== 'floating' || event.button !== 0) return
      const target = event.target as HTMLElement | null
      // 按钮、标签、地址栏等交互元素不参与拖动。
      if (target?.closest('button, input, a, [data-no-drag="true"]')) return
      event.preventDefault()
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      const state: DragState = { pointerX: event.clientX, pointerY: event.clientY, startRect: floatRect, frameId: 0 }
      dragRef.current = state

      const onMove = (moveEvent: PointerEvent) => {
        const drag = dragRef.current
        if (!drag || drag.frameId) return
        drag.frameId = window.requestAnimationFrame(() => {
          const current = dragRef.current
          if (!current) return
          current.frameId = 0
          onSetFloatRect({
            ...current.startRect,
            x: current.startRect.x + (moveEvent.clientX - current.pointerX),
            y: current.startRect.y + (moveEvent.clientY - current.pointerY),
          })
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        const drag = dragRef.current
        dragRef.current = null
        if (drag?.frameId) window.cancelAnimationFrame(drag.frameId)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [floatRect, mode, onSetFloatRect],
  )

  // ── 面板页面里的 Ctrl/Cmd+右键拖动 = 移动悬浮面板（与拖页头等价）。 ──
  // 访客 webview 有自己的事件文档，手势由预加载脚本回传（见 BrowserPanelGuest）；
  // 这里只把状态机算出的矩形写回几何，并一帧只写一次，鼠标高频移动不引发连续重排。
  const handleGuestGesture = useCallback(
    (message: PreviewMouseGestureMessage | null) => {
      const step = stepBrowserPanelGuestDrag(guestDragRef.current, message, floatRectRef.current, readBrowserPanelViewport(), mode)
      guestDragRef.current = step.drag
      if (!step.rect) return step.handled
      guestDragRectRef.current = step.rect
      if (guestDragFrameRef.current === null) {
        guestDragFrameRef.current = window.requestAnimationFrame(() => {
          guestDragFrameRef.current = null
          const rect = guestDragRectRef.current
          guestDragRectRef.current = null
          if (rect) onSetFloatRect(rect)
        })
      }
      return step.handled
    },
    [mode, onSetFloatRect],
  )

  const startFloatResize = useCallback(
    (edge: BrowserPanelResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      const state = { pointerX: event.clientX, pointerY: event.clientY, startRect: floatRect, edge, frameId: 0 }
      resizeRef.current = state

      const onMove = (moveEvent: PointerEvent) => {
        const resize = resizeRef.current
        if (!resize || resize.frameId) return
        resize.frameId = window.requestAnimationFrame(() => {
          const current = resizeRef.current
          if (!current) return
          current.frameId = 0
          onSetFloatRect(resizeBrowserPanelFloatRect(current.startRect, current.edge, moveEvent.clientX - current.pointerX, moveEvent.clientY - current.pointerY, readBrowserPanelViewport()))
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        const resize = resizeRef.current
        resizeRef.current = null
        if (resize?.frameId) window.cancelAnimationFrame(resize.frameId)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [floatRect, onSetFloatRect],
  )

  const startDockResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
      const state = { pointerX: event.clientX, startWidth: dockWidth, frameId: 0 }
      dockResizeRef.current = state

      const onMove = (moveEvent: PointerEvent) => {
        const resize = dockResizeRef.current
        if (!resize || resize.frameId) return
        resize.frameId = window.requestAnimationFrame(() => {
          const current = dockResizeRef.current
          if (!current) return
          current.frameId = 0
          // 第三列在右侧：向左拖变宽。
          onSetDockWidth(clampBrowserPanelDockWidth(current.startWidth - (moveEvent.clientX - current.pointerX)))
        })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        const resize = dockResizeRef.current
        dockResizeRef.current = null
        if (resize?.frameId) window.cancelAnimationFrame(resize.frameId)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [dockWidth, onSetDockWidth],
  )

  const handleSnap = useCallback(
    (edge: BrowserPanelEdge) => {
      onSetFloatRect(snapBrowserPanelFloatRect(edge, readBrowserPanelViewport()))
      if (mode !== 'floating') onSetMode('floating')
    },
    [mode, onSetFloatRect, onSetMode],
  )

  const handleResetFloat = useCallback(() => {
    onSetFloatRect(defaultBrowserPanelFloatRect(readBrowserPanelViewport()))
  }, [onSetFloatRect])

  const menuSections: ContextCascaderSection[] = useMemo(
    () => [
      {
        id: 'mode',
        label: t('codeWorkspace.browserPanelModeSection'),
        items: [
          {
            id: 'dock',
            label: t('codeWorkspace.browserPanelDock'),
            icon: <PanelRight className="h-3.5 w-3.5" />,
            // 非 Code 页没有第三列槽位：只给悬浮形态。
            disabled: mode === 'docked' || !canDock,
            description: canDock ? undefined : t('codeWorkspace.browserPanelDockUnavailable'),
            onSelect: () => onSetMode('docked'),
          },
          {
            id: 'float',
            label: t('codeWorkspace.browserPanelFloat'),
            icon: <PictureInPicture2 className="h-3.5 w-3.5" />,
            disabled: mode === 'floating',
            onSelect: () => onSetMode('floating'),
          },
        ],
      },
      {
        id: 'position',
        label: t('codeWorkspace.browserPanelPositionSection'),
        items: [
          { id: 'top', label: t('codeWorkspace.browserPanelPositionTop'), onSelect: () => handleSnap('top') },
          { id: 'bottom', label: t('codeWorkspace.browserPanelPositionBottom'), onSelect: () => handleSnap('bottom') },
          { id: 'left', label: t('codeWorkspace.browserPanelPositionLeft'), onSelect: () => handleSnap('left') },
          { id: 'right', label: t('codeWorkspace.browserPanelPositionRight'), onSelect: () => handleSnap('right') },
          { id: 'reset', label: t('codeWorkspace.browserPanelResetSize'), onSelect: handleResetFloat },
        ],
      },
    ],
    [canDock, handleResetFloat, handleSnap, mode, onSetMode, t],
  )

  // 层级走 CSS（`.browser-panel` 的 z-index）：面板压在页面内容之上，但恒在应用 chrome
  // （路由操作卡 / 快捷卡 / 抽屉 / 弹窗）之下，不靠内联值覆盖。
  const panelStyle: CSSProperties | undefined =
    mode === 'docked' && dockRect
      ? {
          left: dockRect.x,
          top: dockRect.y,
          width: dockWidth,
          height: dockRect.height,
        }
      : {
          left: floatRect.x,
          top: floatRect.y,
          width: floatRect.width,
          height: floatRect.height,
        }

  return (
    <div ref={panelRef} className={`browser-panel surface-card nodrag is-${mode}${mode === 'docked' && dockFlush ? ' is-flush-adjacent' : ''}${visible ? '' : ' is-hidden'}`} style={panelStyle} aria-hidden={!visible}>
      <div
        className="browser-panel-header app-chrome"
        onPointerDown={handleHeaderPointerDown}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setMenuPosition({ x: event.clientX, y: event.clientY })
        }}
        title={t('codeWorkspace.browserPanelDragHint')}
      >
        <div className="browser-panel-tab-strip">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id
            return (
              <div key={tab.id} className={`browser-panel-tab group/tab${isActive ? ' is-active' : ''}`}>
                <button type="button" className="browser-panel-tab-main" onClick={() => setActiveTab(tab.id)} title={tab.url || t('codeWorkspace.browserPanelNewTab')}>
                  <Globe className="h-3 w-3 shrink-0 opacity-70" />
                  <span className="min-w-0 flex-1 truncate text-[11px]">{browserTabLabel(tab) || t('codeWorkspace.browserPanelUntitledTab')}</span>
                </button>
                <button
                  type="button"
                  className="browser-panel-tab-close"
                  onClick={(event) => {
                    event.stopPropagation()
                    closeTab(tab.id)
                  }}
                  title={t('codeWorkspace.browserPanelCloseTab')}
                  aria-label={t('codeWorkspace.browserPanelCloseTab')}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )
          })}
          <button type="button" className="browser-panel-icon-btn shrink-0" onClick={() => openTab()} title={t('codeWorkspace.browserPanelNewTab')} aria-label={t('codeWorkspace.browserPanelNewTab')}>
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="browser-panel-header-actions">
          <button
            type="button"
            className="browser-panel-icon-btn"
            disabled={mode !== 'docked' && !canDock}
            onClick={() => onSetMode(mode === 'docked' ? 'floating' : 'docked')}
            title={mode === 'docked' ? t('codeWorkspace.browserPanelFloat') : canDock ? t('codeWorkspace.browserPanelDock') : t('codeWorkspace.browserPanelDockUnavailable')}
            aria-label={mode === 'docked' ? t('codeWorkspace.browserPanelFloat') : t('codeWorkspace.browserPanelDock')}
          >
            {mode === 'docked' ? <PictureInPicture2 className="h-3.5 w-3.5" /> : <PanelRight className="h-3.5 w-3.5" />}
          </button>
          <button type="button" className="browser-panel-icon-btn" onClick={onClose} title={t('codeWorkspace.browserPanelClose')} aria-label={t('codeWorkspace.browserPanelClose')}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="browser-panel-toolbar" data-no-drag="true">
        <button type="button" className="browser-panel-icon-btn" onClick={handleBack} disabled={!canGoBack} title={t('codeWorkspace.htmlPreviewBack')} aria-label={t('codeWorkspace.htmlPreviewBack')}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="browser-panel-icon-btn" onClick={handleForward} disabled={!canGoForward} title={t('codeWorkspace.htmlPreviewForward')} aria-label={t('codeWorkspace.htmlPreviewForward')}>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button type="button" className="browser-panel-icon-btn" onClick={handleReload} disabled={!activeTab?.url} title={t('codeWorkspace.htmlRefresh')} aria-label={t('codeWorkspace.htmlRefresh')}>
          <RotateCw className="h-3.5 w-3.5" />
        </button>
        <div className="browser-panel-address">
          <input
            type="text"
            className="browser-panel-address-input"
            value={addressDraft}
            spellCheck={false}
            placeholder={t('codeWorkspace.htmlPreviewUrlHint')}
            onChange={(event) => setAddressDraft(event.target.value)}
            onFocus={(event) => {
              setAddressFocused(true)
              event.currentTarget.select()
            }}
            onBlur={() => {
              setAddressFocused(false)
              setAddressDraft(activeUrl)
            }}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Enter') {
                event.preventDefault()
                submitAddress()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                setAddressDraft(activeUrl)
                event.currentTarget.blur()
              }
            }}
          />
        </div>
      </div>

      <div className="browser-panel-body">
        {tabs.length === 0 ? (
          <div className="browser-panel-empty">
            <Globe className="h-5 w-5" aria-hidden="true" />
            <p className="browser-panel-empty-title">{t('codeWorkspace.browserPanelEmptyTitle')}</p>
            <p className="browser-panel-empty-hint">{t('codeWorkspace.browserPanelEmptyHint')}</p>
            <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => openTab()}>
              <Plus className="h-3.5 w-3.5" />
              {t('codeWorkspace.browserPanelNewTab')}
            </button>
            <BrowserPanelHistoryList entries={history} onOpen={openUrl} onRemove={removeHistoryEntry} />
          </div>
        ) : (
          tabs.map((tab) =>
            tab.url ? (
              <BrowserPanelGuest key={tab.id} tabId={tab.id} url={tab.url} active={tab.id === activeTab?.id} navCommand={navCommands[tab.id] ?? null} onRegister={handleRegister} onNavigate={handleNavigate} onTitle={handleTitle} onNavigateState={handleNavigateState} onGuestGesture={handleGuestGesture} />
            ) : (
              <div key={tab.id} className={`browser-panel-guest${tab.id === activeTab?.id ? ' is-active' : ' is-inactive'}`}>
                <div className="browser-panel-empty">
                  <Globe className="h-5 w-5" aria-hidden="true" />
                  <p className="browser-panel-empty-title">{t('codeWorkspace.browserPanelEmptyTitle')}</p>
                  <p className="browser-panel-empty-hint">{t('codeWorkspace.browserPanelEmptyHint')}</p>
                  <BrowserPanelHistoryList entries={history} onOpen={openUrl} onRemove={removeHistoryEntry} />
                </div>
              </div>
            ),
          )
        )}
      </div>

      {mode === 'docked' ? (
        <div className="browser-panel-dock-resize" onPointerDown={startDockResize}>
          <div className="browser-panel-dock-resize-line" />
        </div>
      ) : (
        <>
          {FLOAT_RESIZE_EDGES.map((edge) => (
            <div key={edge} className="browser-panel-float-resize" style={edgeStyle(edge)} onPointerDown={startFloatResize(edge)} />
          ))}
        </>
      )}

      {menuPosition && <ContextCascader x={menuPosition.x} y={menuPosition.y} layout="grouped" sections={menuSections} onClose={() => setMenuPosition(null)} />}
    </div>
  )
}
