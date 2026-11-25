import { CircleStop, ListTree, Loader2, Play, Settings2, SquareTerminal } from 'lucide-react'
import { memo, type MouseEvent as ReactMouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { getEffectiveRunTasks, type RunTask, type RunTaskProjectFields } from '../../../shared/runTasks'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { isRunTaskActive, runTaskDotClass, runTaskStateBadgeClass } from './runTasks.helpers'

type RunTasksQuickCardProps = {
  project: RunTaskProjectFields & { id: string; path: string }
  /** 打开完整的任务管理弹窗（配置 / 自动识别 / 编辑）。 */
  onOpenManager: () => void
  children: ReactNode
}

const VIEWPORT_PADDING = 12
const TRIGGER_GAP = 6
const HIDE_DELAY_MS = 160
const CARD_WIDTH = 332
const CARD_MAX_HEIGHT = 420
const CARD_Z_INDEX = 1140

/** 工具条「运行任务」悬浮卡片：hover 展开任务列表，点击行即启动/停止，避免每次打开管理弹窗。 */
function RunTasksQuickCardInner({ project, onOpenManager, children }: RunTasksQuickCardProps) {
  const { t } = useI18n()
  const config = useAppStore((s) => s.runTaskConfigs[project.id])
  const taskStates = useAppStore((s) => s.runTaskStates[project.id])
  const loadRunTaskConfig = useAppStore((s) => s.loadRunTaskConfig)
  const startRunTask = useAppStore((s) => s.startRunTask)
  const stopRunTask = useAppStore((s) => s.stopRunTask)
  const startAllRunTasks = useAppStore((s) => s.startAllRunTasks)
  const stopAllRunTasks = useAppStore((s) => s.stopAllRunTasks)

  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null)
  const [terminalPendingTaskId, setTerminalPendingTaskId] = useState<string | null>(null)
  const [bulkPending, setBulkPending] = useState<'start' | 'stop' | null>(null)
  const [layout, setLayout] = useState({ top: 0, left: 0, width: CARD_WIDTH, maxHeight: CARD_MAX_HEIGHT })
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverStateRef = useRef({ trigger: false, card: false })

  // 配置优先，没有配置时沿用旧版运行命令合成的默认任务（与管理弹窗一致）。
  const tasks = useMemo(() => getEffectiveRunTasks(project, config ?? null).tasks.map((item) => item.task), [config, project])
  const activeCount = tasks.filter((task) => isRunTaskActive(taskStates?.[task.id]?.state)).length

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const isWithinCardArea = useCallback((target: EventTarget | null) => {
    return target instanceof Node && Boolean(triggerRef.current?.contains(target) || cardRef.current?.contains(target))
  }, [])

  const scheduleHide = useCallback(() => {
    clearHideTimer()
    hideTimerRef.current = setTimeout(() => {
      if (hoverStateRef.current.trigger || hoverStateRef.current.card) return
      if (cardRef.current?.contains(document.activeElement)) return
      setShow(false)
    }, HIDE_DELAY_MS)
  }, [clearHideTimer])

  const updateLayout = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = Math.min(CARD_WIDTH, window.innerWidth - VIEWPORT_PADDING * 2)
    const top = Math.max(VIEWPORT_PADDING, Math.min(rect.bottom + TRIGGER_GAP, window.innerHeight - VIEWPORT_PADDING - 120))
    const maxHeight = Math.max(96, Math.min(CARD_MAX_HEIGHT, window.innerHeight - top - VIEWPORT_PADDING))
    // 头部按钮贴近窗口右侧：卡片右对齐触发按钮，避免左侧对齐后溢出被夹回。
    const left = Math.max(VIEWPORT_PADDING, Math.min(rect.right - width, window.innerWidth - VIEWPORT_PADDING - width))
    setLayout((prev) => (prev.top === top && prev.left === left && prev.width === width && prev.maxHeight === maxHeight ? prev : { top, left, width, maxHeight }))
  }, [])

  const handleTriggerEnter = useCallback(() => {
    hoverStateRef.current.trigger = true
    clearHideTimer()
    updateLayout()
    setShow(true)
  }, [clearHideTimer, updateLayout])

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

  const openManager = useCallback(() => {
    setShow(false)
    onOpenManager()
  }, [onOpenManager])

  const handleToggleTask = async (task: RunTask) => {
    const state = taskStates?.[task.id]?.state
    if (pendingTaskId || bulkPending || state === 'stopping') return
    setPendingTaskId(task.id)
    try {
      if (isRunTaskActive(state)) await stopRunTask(project.id, task.id)
      else await startRunTask(project.id, project.path, task)
    } finally {
      setPendingTaskId(null)
    }
  }

  const handleStartInTerminal = async (task: RunTask) => {
    if (pendingTaskId || terminalPendingTaskId || bulkPending) return
    setTerminalPendingTaskId(task.id)
    try {
      // 一次性在外部终端启动：临时覆盖 startupMode，不写回任务配置。
      await startRunTask(project.id, project.path, { ...task, startupMode: 'terminal' })
    } finally {
      setTerminalPendingTaskId(null)
    }
  }

  const handleStartAll = async () => {
    if (bulkPending) return
    setBulkPending('start')
    try {
      await startAllRunTasks(project.id, project.path)
    } finally {
      setBulkPending(null)
    }
  }

  const handleStopAll = async () => {
    if (bulkPending) return
    setBulkPending('stop')
    try {
      await stopAllRunTasks(project.id)
    } finally {
      setBulkPending(null)
    }
  }

  // 每次展开都回读配置，外部（编辑器 / Agent）改动的任务能及时反映。
  useEffect(() => {
    if (!show) return
    let disposed = false
    setLoading(true)
    void loadRunTaskConfig(project.id, project.path).finally(() => {
      if (!disposed) setLoading(false)
    })
    return () => {
      disposed = true
    }
  }, [show, project.id, project.path, loadRunTaskConfig])

  useEffect(() => {
    if (!show) {
      hoverStateRef.current = { trigger: false, card: false }
      return
    }

    const handleReposition = () => updateLayout()
    const handlePointerDown = (event: globalThis.MouseEvent) => {
      if (isWithinCardArea(event.target)) return
      setShow(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShow(false)
    }

    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [isWithinCardArea, show, updateLayout])

  useEffect(() => {
    return () => {
      clearHideTimer()
    }
  }, [clearHideTimer])

  const anyActive = activeCount > 0

  return (
    <div ref={triggerRef} className="relative inline-flex" onMouseEnter={handleTriggerEnter} onMouseLeave={handleTriggerLeave} onClick={openManager}>
      {children}
      {show
        ? createPortal(
            <div
              ref={cardRef}
              className="fixed flex flex-col overflow-hidden rounded-[16px]"
              style={{
                top: layout.top,
                left: layout.left,
                width: layout.width,
                maxHeight: layout.maxHeight,
                zIndex: CARD_Z_INDEX,
                background: 'var(--color-popover)',
                border: '1px solid var(--color-border)',
                boxShadow: 'var(--shadow-popover)',
                backdropFilter: 'saturate(145%) blur(14px)',
                WebkitBackdropFilter: 'saturate(145%) blur(14px)',
              }}
              aria-label={t('runTasks.title')}
              onMouseEnter={handleCardEnter}
              onMouseLeave={handleCardLeave}
              // 浮层挂在 body 上：拦截 pointerdown，避免窗口头部卡片把点击判定为外部点击后卸载自身。
              onPointerDown={(event) => {
                event.stopPropagation()
              }}
              onClick={(event) => {
                event.stopPropagation()
              }}
            >
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--color-border)] px-3 py-2">
                <div className="inline-flex min-w-0 items-center gap-1.5">
                  <ListTree className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />
                  <span className="truncate text-[12px] font-semibold text-[color:var(--color-foreground)]">{t('runTasks.title')}</span>
                </div>
                {activeCount > 0 && <span className="shrink-0 rounded-full bg-[color:var(--color-success-background)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-success)]">{t('runTasks.quickCard.activeCount', { count: activeCount })}</span>}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-1.5" style={{ overscrollBehavior: 'contain' }}>
                {tasks.length === 0 ? (
                  loading ? (
                    <div className="flex flex-col gap-1.5 px-1 py-1">
                      <div className="git-panel-skeleton h-8 w-full rounded-[10px]" />
                      <div className="git-panel-skeleton h-8 w-[82%] rounded-[10px]" />
                    </div>
                  ) : (
                    <p className="px-2.5 py-3 text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('runTasks.quickCard.empty')}</p>
                  )
                ) : (
                  <div className="flex flex-col gap-0.5">
                    {tasks.map((task) => {
                      const state = taskStates?.[task.id]?.state
                      const active = isRunTaskActive(state)
                      const busy = pendingTaskId === task.id
                      const terminalBusy = terminalPendingTaskId === task.id
                      const disabled = busy || terminalBusy || state === 'stopping' || Boolean(bulkPending)
                      return (
                        <div key={task.id} className="flex w-full min-w-0 items-center gap-1 rounded-[12px] px-2 py-1.5 transition-colors hover:bg-[color:var(--color-accent)]">
                          <button
                            type="button"
                            className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default disabled:opacity-60"
                            disabled={disabled}
                            onClick={() => {
                              void handleToggleTask(task)
                            }}
                            title={t(active ? 'runTasks.quickCard.stopTask' : 'runTasks.quickCard.startTask', { name: task.name })}
                          >
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${runTaskDotClass(state)}`} />
                            <span className="min-w-0 flex-1">
                              <span className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-[12px] font-medium text-[color:var(--color-foreground)]">{task.name}</span>
                                {task.isDefault && <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[9.5px] text-[color:var(--color-muted-foreground)]">{t('runTasks.defaultBadge')}</span>}
                                {task.enabled === false && <span className="shrink-0 rounded-full border border-[color:var(--color-border)] px-1.5 py-0.5 text-[9.5px] text-[color:var(--color-muted-foreground)]">{t('runTasks.disabledBadge')}</span>}
                                {state && state !== 'idle' && <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${runTaskStateBadgeClass(state)}`}>{t(`runTasks.taskState.${state}`)}</span>}
                              </span>
                              <span className="block truncate font-mono text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{task.command}</span>
                            </span>
                            <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${active ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-success)]'}`}>
                              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : active ? <CircleStop className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-background)] hover:text-[color:var(--color-foreground)] disabled:cursor-default disabled:opacity-60"
                            disabled={terminalBusy || active || Boolean(pendingTaskId) || Boolean(bulkPending)}
                            onClick={() => {
                              void handleStartInTerminal(task)
                            }}
                            title={t('runTasks.startInTerminal')}
                          >
                            {terminalBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <SquareTerminal className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center justify-between gap-1.5 border-t border-[color:var(--color-border)] px-2 py-2">
                <button type="button" className="quiet-control inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={openManager} title={t('runTasks.quickCard.openManager')}>
                  <Settings2 className="h-3 w-3 shrink-0" />
                  {t('runTasks.quickCard.openManager')}
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="quiet-control inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-success)] disabled:opacity-45"
                    onClick={() => {
                      void handleStartAll()
                    }}
                    disabled={Boolean(bulkPending) || tasks.length === 0 || anyActive}
                    title={t('runTasks.startAll')}
                  >
                    {bulkPending === 'start' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                    {t('runTasks.startAll')}
                  </button>
                  <button
                    type="button"
                    className="quiet-control inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-destructive)] disabled:opacity-45"
                    onClick={() => {
                      void handleStopAll()
                    }}
                    disabled={Boolean(bulkPending) || !anyActive}
                    title={t('runTasks.stopAll')}
                  >
                    {bulkPending === 'stop' ? <Loader2 className="h-3 w-3 animate-spin" /> : <CircleStop className="h-3 w-3" />}
                    {t('runTasks.stopAll')}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}

export const RunTasksQuickCard = memo(RunTasksQuickCardInner)
