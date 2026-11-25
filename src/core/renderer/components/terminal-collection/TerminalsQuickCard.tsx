import { Eye, ListTree, Server, SquareTerminal, TerminalSquare } from 'lucide-react'
import { memo, type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { TerminalProcessKind } from '../../../shared/terminals'
import { sortProjectsByRecency } from '../../../shared/terminals'
import { useI18n } from '../../i18n'
import { buildTerminalCollectionModel, type CollectionProjectGroup, type CollectionTerminalItem } from '../../lib/terminalCollectionModel'
import { projectDisplayName } from '../../lib/projectDisplay'
import { useAppStore } from '../../stores/appStore'

type TerminalsQuickCardProps = {
  /** 单项目模式：传入项目 id 后卡片直接展示该项目终端列表，不再有一级项目列表与二级浮层。 */
  projectId?: string
  children: ReactNode
}

const VIEWPORT_PADDING = 12
const TRIGGER_GAP = 6
const FLYOUT_GAP = 6
const HIDE_DELAY_MS = 160
const CARD_WIDTH = 280
const CARD_MAX_HEIGHT = 420
const FLYOUT_WIDTH = 248
const FLYOUT_MAX_HEIGHT = 300
const CARD_Z_INDEX = 1140

function kindIcon(kind: TerminalProcessKind) {
  switch (kind) {
    case 'primary':
      return <Server className="h-3 w-3 shrink-0" />
    case 'run':
      return <ListTree className="h-3 w-3 shrink-0" />
    case 'script':
      return <SquareTerminal className="h-3 w-3 shrink-0" />
    case 'toolbox':
      return <Eye className="h-3 w-3 shrink-0" />
    case 'float':
      return <TerminalSquare className="h-3 w-3 shrink-0" />
  }
}

function statusDotClass(status: string): string {
  if (status === 'running' || status === 'ready') return 'bg-[color:var(--color-success)]'
  if (status === 'stopping' || status === 'starting') return 'bg-[color:var(--color-warning)]'
  if (status === 'failed' || status === 'error') return 'bg-[color:var(--color-destructive)]'
  return 'bg-[color:var(--color-muted-foreground)]'
}

/**
 * 头部「终端」按钮的悬浮快捷卡：默认（首页）一级为已有终端的项目列表（按最近打开），
 * 悬浮项目行时左侧弹出二级浮层展示该项目的终端标签；传入 projectId 则直接进入
 * 单项目模式，卡片只展示该项目终端列表。点击即唤起终端面板并定位。
 */
function TerminalsQuickCardInner({ projectId, children }: TerminalsQuickCardProps) {
  const { t } = useI18n()
  const projects = useAppStore((s) => s.projects)
  const inventory = useAppStore((s) => s.terminalInventory)
  const processes = useAppStore((s) => s.processes)
  const runTaskStates = useAppStore((s) => s.runTaskStates)
  const runTaskConfigs = useAppStore((s) => s.runTaskConfigs)
  const showToolbox = useAppStore((s) => s.collectionShowToolbox)
  const pendingTerminals = useAppStore((s) => s.collectionPendingTerminals)
  const revealTerminal = useAppStore((s) => s.revealTerminal)

  const [show, setShow] = useState(false)
  const [hoveredProjectId, setHoveredProjectId] = useState<string | null>(null)
  const [cardLayout, setCardLayout] = useState({ top: 0, left: 0, width: CARD_WIDTH, maxHeight: CARD_MAX_HEIGHT })
  const [flyoutLayout, setFlyoutLayout] = useState({ top: 0, right: 0, maxHeight: FLYOUT_MAX_HEIGHT })
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const flyoutRef = useRef<HTMLDivElement | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverStateRef = useRef({ trigger: false, card: false, flyout: false })

  const model = useMemo(
    () =>
      buildTerminalCollectionModel({
        inventory,
        projects,
        showToolbox,
        processes,
        runTaskStates,
        runTaskConfigs,
        titles: Object.fromEntries(projects.map((project) => [project.id, project.terminalDock?.titles ?? {}])),
        pendingTerminals,
        ordinalLabels: {
          script: (token) => t('terminalCollection.scriptOrdinal', { n: token }),
          terminal: (token) => t('terminalCollection.terminalOrdinal', { n: token }),
        },
      }),
    [inventory, pendingTerminals, processes, projects, runTaskConfigs, runTaskStates, showToolbox, t],
  )

  const groupsByProjectId = useMemo(() => new Map(model.groups.map((group) => [group.projectId, group])), [model.groups])
  // 只列已有终端的项目（含启动中占位），无终端的项目不出现在快捷卡里。
  const recentProjects = useMemo(() => sortProjectsByRecency(projects).filter((project) => (groupsByProjectId.get(project.id)?.terminals.length ?? 0) > 0), [groupsByProjectId, projects])
  const hoveredGroup: CollectionProjectGroup | null = hoveredProjectId ? (groupsByProjectId.get(hoveredProjectId) ?? null) : null
  const hoveredProject = hoveredProjectId ? (projects.find((project) => project.id === hoveredProjectId) ?? null) : null

  // 单项目模式：卡片直接展示该项目终端（含启动中占位）。
  const singleGroup = projectId ? (groupsByProjectId.get(projectId) ?? null) : null

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const isWithinCardArea = useCallback((target: EventTarget | null) => {
    return target instanceof Node && Boolean(triggerRef.current?.contains(target) || cardRef.current?.contains(target) || flyoutRef.current?.contains(target))
  }, [])

  const scheduleHide = useCallback(() => {
    clearHideTimer()
    hideTimerRef.current = setTimeout(() => {
      if (hoverStateRef.current.trigger || hoverStateRef.current.card || hoverStateRef.current.flyout) return
      setShow(false)
    }, HIDE_DELAY_MS)
  }, [clearHideTimer])

  const updateCardLayout = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.min(CARD_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2)
    const top = Math.max(VIEWPORT_PADDING, Math.min(rect.bottom + TRIGGER_GAP, window.innerHeight - VIEWPORT_PADDING - 120))
    const maxHeight = Math.max(96, Math.min(CARD_MAX_HEIGHT, window.innerHeight - top - VIEWPORT_PADDING))
    // 头部按钮贴近窗口右侧：卡片右对齐触发按钮。
    const left = Math.max(VIEWPORT_PADDING, Math.min(rect.right - width, window.innerWidth - VIEWPORT_PADDING - width))
    setCardLayout((prev) => (prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight ? prev : { top, left, width, maxHeight }))
  }, [])

  const updateFlyoutLayout = useCallback((rowRect: DOMRect) => {
    const cardRect = cardRef.current?.getBoundingClientRect()
    if (!cardRect) return
    // 二级浮层贴在一级卡片左侧：CSS right 是距视口右缘的距离，需从卡片左缘换算。
    const desiredRight = window.innerWidth - cardRect.left + FLYOUT_GAP
    const right = Math.max(VIEWPORT_PADDING, Math.min(desiredRight, window.innerWidth - FLYOUT_WIDTH - VIEWPORT_PADDING))
    // 二级浮层顶部对齐项目行；空间不足时上移并压缩高度。
    const maxAvailable = window.innerHeight - VIEWPORT_PADDING - rowRect.top
    const maxHeight = Math.min(FLYOUT_MAX_HEIGHT, Math.max(96, maxAvailable))
    const top = Math.max(VIEWPORT_PADDING, Math.min(rowRect.top, window.innerHeight - VIEWPORT_PADDING - maxHeight))
    setFlyoutLayout((prev) => (prev.top === top && prev.right === right && prev.maxHeight === maxHeight ? prev : { top, right, maxHeight }))
  }, [])

  const handleTriggerEnter = useCallback(() => {
    hoverStateRef.current.trigger = true
    clearHideTimer()
    updateCardLayout()
    setShow(true)
  }, [clearHideTimer, updateCardLayout])

  const handleTriggerLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.trigger = false
    if (event.relatedTarget instanceof Node && isWithinCardArea(event.relatedTarget)) return
    scheduleHide()
  }

  const handleCardEnter = () => {
    hoverStateRef.current.card = true
    clearHideTimer()
  }

  const handleCardLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.card = false
    if (event.relatedTarget instanceof Node && isWithinCardArea(event.relatedTarget)) return
    scheduleHide()
  }

  const handleFlyoutEnter = () => {
    hoverStateRef.current.flyout = true
    clearHideTimer()
  }

  const handleFlyoutLeave = (event: ReactMouseEvent<HTMLDivElement>) => {
    hoverStateRef.current.flyout = false
    if (event.relatedTarget instanceof Node && isWithinCardArea(event.relatedTarget)) return
    scheduleHide()
  }

  const handleProjectHover = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      setHoveredProjectId(event.currentTarget.dataset.projectId ?? null)
      updateFlyoutLayout(event.currentTarget.getBoundingClientRect())
    },
    [updateFlyoutLayout],
  )

  const closeCard = useCallback(() => {
    hoverStateRef.current = { trigger: false, card: false, flyout: false }
    clearHideTimer()
    setShow(false)
  }, [clearHideTimer])

  const handleProjectClick = useCallback(
    (projectId: string) => {
      revealTerminal(projectId)
      closeCard()
    },
    [closeCard, revealTerminal],
  )

  const handleTerminalClick = useCallback(
    (projectId: string, processKey: string) => {
      revealTerminal(projectId, processKey)
      closeCard()
    },
    [closeCard, revealTerminal],
  )

  useEffect(() => {
    if (!show) {
      hoverStateRef.current = { trigger: false, card: false, flyout: false }
      setHoveredProjectId(null)
      return
    }

    const handleReposition = () => updateCardLayout()
    const handlePointerDown = (event: MouseEvent) => {
      if (isWithinCardArea(event.target)) return
      setShow(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 焦点在其它 body 浮层里时，Esc 先交给那个浮层。
      const active = document.activeElement
      if (active instanceof HTMLElement && !isWithinCardArea(active) && active !== document.body) return
      setShow(false)
    }

    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isWithinCardArea, show, updateCardLayout])

  useEffect(() => () => clearHideTimer(), [clearHideTimer])

  const cardStyle = {
    top: cardLayout.top,
    left: cardLayout.left,
    width: cardLayout.width,
    maxHeight: cardLayout.maxHeight,
    zIndex: CARD_Z_INDEX,
    background: 'var(--color-popover)',
    border: '1px solid var(--color-border)',
    boxShadow: 'var(--shadow-popover)',
    backdropFilter: 'saturate(145%) blur(14px)',
    WebkitBackdropFilter: 'saturate(145%) blur(14px)',
  } as const

  const renderTerminalRows = (terminalProjectId: string, terminals: CollectionTerminalItem[]) => (
    <div className="flex flex-col gap-0.5">
      {terminals.map((terminal) => (
        <div
          key={terminal.processKey}
          className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[12px] px-2.5 py-1.5 text-[11px] transition-colors hover:bg-[color:var(--color-accent)]"
          onClick={() => handleTerminalClick(terminalProjectId, terminal.processKey)}
          title={`${terminal.title} · ${t(`terminalCollection.kindLabel.${terminal.kind}`)}`}
        >
          <span className="shrink-0 text-[color:var(--color-muted-foreground)]">{kindIcon(terminal.kind)}</span>
          <span className="min-w-0 flex-1 truncate font-medium text-[color:var(--color-foreground)]">{terminal.title}</span>
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass(terminal.status)}`} />
        </div>
      ))}
    </div>
  )

  return (
    <div ref={triggerRef} className="relative inline-flex" onMouseEnter={handleTriggerEnter} onMouseLeave={handleTriggerLeave} onClick={closeCard}>
      {children}
      {show
        ? createPortal(
            <div
              ref={cardRef}
              data-app-route-card-extension=""
              className="fixed flex flex-col overflow-hidden rounded-[16px]"
              style={cardStyle}
              aria-label={t('terminalCollection.title')}
              onMouseEnter={handleCardEnter}
              onMouseLeave={handleCardLeave}
              // 浮层挂在 body 上：拦截 pointerdown/click，避免头部卡片与按钮点击判定误伤。
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex shrink-0 items-center gap-1.5 border-b border-[color:var(--color-border)] px-3 py-2">
                <SquareTerminal className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
                <span className="truncate text-[12px] font-semibold text-[color:var(--color-foreground)]">{t('terminalCollection.title')}</span>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-1.5" style={{ overscrollBehavior: 'contain' }}>
                {projectId ? (
                  singleGroup && singleGroup.terminals.length > 0 ? (
                    renderTerminalRows(projectId, singleGroup.terminals)
                  ) : (
                    <p className="px-2.5 py-2.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.emptyTerminals')}</p>
                  )
                ) : recentProjects.length === 0 ? (
                  <p className="px-2.5 py-3 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('terminalCollection.emptyTerminalsHint')}</p>
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {recentProjects.map((project) => {
                      const group = groupsByProjectId.get(project.id) ?? null
                      const hovered = hoveredProjectId === project.id
                      return (
                        <div
                          key={project.id}
                          data-project-id={project.id}
                          className={`flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-[12px] px-2.5 py-1.5 transition-colors ${hovered ? 'bg-[color:var(--color-accent)]' : 'hover:bg-[color:var(--color-accent)]'}`}
                          onMouseEnter={handleProjectHover}
                          onClick={() => handleProjectClick(project.id)}
                          title={t('terminalCollection.openProjectTerminals', { name: projectDisplayName(project) })}
                        >
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${group && group.runningCount > 0 ? 'bg-[color:var(--color-success)]' : 'bg-transparent'}`} />
                          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[color:var(--color-foreground)]">{projectDisplayName(project)}</span>
                          {group && group.terminals.length > 0 && <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[9.5px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.terminalCount', { n: group.terminals.length })}</span>}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
      {show && !projectId && hoveredProject
        ? createPortal(
            <div
              ref={flyoutRef}
              data-app-route-card-extension=""
              className="fixed flex flex-col overflow-hidden rounded-[16px]"
              style={{ ...cardStyle, top: flyoutLayout.top, left: 'auto', right: flyoutLayout.right, width: FLYOUT_WIDTH, maxHeight: flyoutLayout.maxHeight }}
              aria-label={projectDisplayName(hoveredProject)}
              onMouseEnter={handleFlyoutEnter}
              onMouseLeave={handleFlyoutLeave}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
            >
              <div className="min-h-0 flex-1 overflow-y-auto p-1.5" style={{ overscrollBehavior: 'contain' }}>
                {hoveredGroup && hoveredGroup.terminals.length > 0 ? renderTerminalRows(hoveredProject.id, hoveredGroup.terminals) : <p className="px-2.5 py-2.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.emptyTerminals')}</p>}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

export const TerminalsQuickCard = memo(TerminalsQuickCardInner)
