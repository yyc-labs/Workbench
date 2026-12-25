import { Home, Keyboard, MousePointer2, PanelRight, TerminalSquare } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { BROWSER_PANEL_TOGGLE_ACCELERATORS, type BrowserPanelToggleAccelerator, FLOATING_TERMINAL_TOGGLE_ACCELERATORS, type FloatingTerminalToggleAccelerator, GLOBAL_HOME_SHORTCUT_BEHAVIORS, type GlobalHomeShortcutBehavior, type ShortcutPreferencesConfig } from '../../../shared/types'
import { Select, type SelectOption } from '../../components/ui/select'
import { Slider } from '../../components/ui/slider'
import { useI18n } from '../../i18n'
import { clampHistoryStepDistance, computeHistorySteps, GESTURE_HISTORY_STEP_DISTANCE, GESTURE_HISTORY_STEP_DISTANCE_MAX, GESTURE_HISTORY_STEP_DISTANCE_MIN, resolveHistoryScrub } from '../../lib/mouseGestureRecognition'

const FLOATING_TERMINAL_ACCELERATOR_OPTION_KEYS: Record<FloatingTerminalToggleAccelerator, string> = {
  'CommandOrControl+J': 'j',
  'CommandOrControl+Shift+J': 'shiftJ',
  'CommandOrControl+`': 'backquote',
  disabled: 'disabled',
}

const BROWSER_PANEL_ACCELERATOR_OPTION_KEYS: Record<BrowserPanelToggleAccelerator, string> = {
  'CommandOrControl+B': 'b',
  'CommandOrControl+Shift+B': 'shiftB',
  'CommandOrControl+Alt+B': 'altB',
  disabled: 'disabled',
}

const GLOBAL_HOME_BEHAVIOR_OPTION_KEYS: Record<GlobalHomeShortcutBehavior, string> = {
  home: 'home',
  'restore-window': 'restoreWindow',
}

/** 演示条只画这么多格：再多也只是为了让人摸到「一格多远」，不需要复刻 60 格上限。 */
const DEMO_CAPACITY = 4
const DEMO_OFFSETS = (() => {
  const offsets: number[] = []
  for (let i = -DEMO_CAPACITY; i <= DEMO_CAPACITY; i += 1) {
    if (i !== 0) offsets.push(i)
  }
  return offsets
})()

type SettingsShortcutsPanelProps = {
  shortcutPreferences?: ShortcutPreferencesConfig
  onSave: (shortcutPreferences: ShortcutPreferencesConfig) => Promise<void> | void
  gestureHistoryStepDistance?: number
  onSaveGestureHistoryStepDistance?: (distance: number) => Promise<void> | void
}

type ShortcutGuideItem = {
  id: string
  trigger: string
  titleKey: string
  descriptionKey: string
  detail?: ReactNode
}

type ShortcutGuideCard = {
  id: string
  titleKey: string
  descriptionKey: string
  items: ShortcutGuideItem[]
}

function ShortcutTriggerBadge({ trigger }: { trigger: string }) {
  return (
    <span className="inline-flex rounded-full border px-2.5 py-1 font-mono text-[11px] text-[color:var(--color-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
      {trigger}
    </span>
  )
}

function ShortcutGuideCardView({ card, t }: { card: ShortcutGuideCard; t: (key: string) => string }) {
  return (
    <section className="quiet-control rounded-[22px] p-5">
      <div>
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t(card.titleKey)}</h3>
        <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t(card.descriptionKey)}</p>
      </div>

      <div className="mt-4 space-y-3">
        {card.items.map((item) => (
          <div key={item.id} className="rounded-[18px] bg-[color:var(--color-card)] px-4 py-3 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <ShortcutTriggerBadge trigger={item.trigger} />
              <span className="text-sm font-medium text-[color:var(--color-foreground)]">{t(item.titleKey)}</span>
            </div>
            <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t(item.descriptionKey)}</p>
            {item.detail}
          </div>
        ))}
      </div>
    </section>
  )
}

/**
 * 每格像素数：滑杆改的是本地草稿，松手才落盘，避免拖动过程中每帧一次 IPC；
 * 下方演示条复用与手势完全相同的 resolveHistoryScrub + computeHistorySteps，
 * 所以这里摸到的手感就是实机上的手感。
 */
function GestureStepDistanceControl({ distance, busy, onCommit }: { distance: number; busy: boolean; onCommit: (distance: number) => void }) {
  const { t } = useI18n()
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [draft, setDraft] = useState(distance)
  const [anchorX, setAnchorX] = useState<number | null>(null)
  const [cursorX, setCursorX] = useState(0)

  useEffect(() => setDraft(distance), [distance])
  useEffect(() => {
    const stop = () => setAnchorX(null)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    return () => {
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
  }, [])

  const relativeX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    return rect ? clientX - rect.left : 0
  }

  const scrub = anchorX === null ? null : resolveHistoryScrub(anchorX, cursorX, 'back')
  const steps = scrub ? computeHistorySteps(scrub.travel, DEMO_CAPACITY, draft) : 0
  const settled = scrub !== null && scrub.travel > 0

  return (
    <div className="gesture-step-control">
      <div className="gesture-step-control__head">
        <span className="gesture-step-control__label">{t('settings.shortcuts.gestureStepDistance.label')}</span>
        <span className="gesture-step-control__value">{draft} px</span>
        {draft !== GESTURE_HISTORY_STEP_DISTANCE ? (
          <button type="button" className="gesture-step-control__reset" disabled={busy} onClick={() => onCommit(GESTURE_HISTORY_STEP_DISTANCE)} title={t('settings.shortcuts.gestureStepDistance.resetHint')}>
            {t('settings.shortcuts.gestureStepDistance.reset')}
          </button>
        ) : null}
      </div>

      <Slider
        className="gesture-step-control__slider"
        min={GESTURE_HISTORY_STEP_DISTANCE_MIN}
        max={GESTURE_HISTORY_STEP_DISTANCE_MAX}
        step={4}
        value={draft}
        disabled={busy}
        aria-label={t('settings.shortcuts.gestureStepDistance.label')}
        onValueChange={(value) => setDraft(clampHistoryStepDistance(value))}
        onValueCommit={(value) => onCommit(clampHistoryStepDistance(value))}
      />

      <div className="gesture-step-control__scale">
        <span>{GESTURE_HISTORY_STEP_DISTANCE_MIN} px</span>
        <span>{t('settings.shortcuts.gestureStepDistance.hint')}</span>
        <span>{GESTURE_HISTORY_STEP_DISTANCE_MAX} px</span>
      </div>

      <div
        ref={trackRef}
        className="gesture-step-demo"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          const x = relativeX(event.clientX)
          setAnchorX(x)
          setCursorX(x)
        }}
        onPointerMove={(event) => {
          if (anchorX === null) return
          setCursorX(relativeX(event.clientX))
        }}
      >
        {anchorX === null ? (
          <span className="gesture-step-demo__idle">{t('settings.shortcuts.gestureStepDistance.demoIdle')}</span>
        ) : (
          <>
            {DEMO_OFFSETS.map((offset) => {
              const active = settled && (offset < 0 ? scrub.direction === 'back' : scrub.direction === 'forward') && steps >= Math.abs(offset)
              return (
                <span key={offset} className={`gesture-step-demo__tick${active ? ' is-active' : ''}${offset < 0 ? ' is-back' : ' is-forward'}`} style={{ left: `${anchorX + offset * draft}px` }}>
                  <i />
                  <em>{Math.abs(offset)}</em>
                </span>
              )
            })}
            <span className="gesture-step-demo__anchor" style={{ left: `${anchorX}px` }} />
            <span className={`gesture-step-demo__cursor${settled ? (scrub.direction === 'back' ? ' is-back' : ' is-forward') : ''}`} style={{ left: `${cursorX}px` }} />
          </>
        )}
        <span className="gesture-step-demo__readout">{steps > 0 ? t(settled && scrub.direction === 'back' ? 'settings.shortcuts.gestureStepDistance.demoBack' : 'settings.shortcuts.gestureStepDistance.demoForward', { count: steps }) : t('settings.shortcuts.gestureStepDistance.demoPending')}</span>
      </div>
    </div>
  )
}

function SettingsShortcutsPanel({ shortcutPreferences, onSave, gestureHistoryStepDistance, onSaveGestureHistoryStepDistance }: SettingsShortcutsPanelProps) {
  const { t } = useI18n()
  const [openViewer, setOpenViewer] = useState(Boolean(shortcutPreferences?.quickTranscriptCaptureOpenViewer))
  const [globalHomeBehavior, setGlobalHomeBehavior] = useState<GlobalHomeShortcutBehavior>(shortcutPreferences?.globalHomeShortcutBehavior ?? 'home')
  const [floatingTerminalAccelerator, setFloatingTerminalAccelerator] = useState<FloatingTerminalToggleAccelerator>(shortcutPreferences?.floatingTerminalToggleAccelerator ?? 'CommandOrControl+J')
  const [browserPanelAccelerator, setBrowserPanelAccelerator] = useState<BrowserPanelToggleAccelerator>(shortcutPreferences?.browserPanelToggleAccelerator ?? 'CommandOrControl+B')
  const [saving, setSaving] = useState(false)
  const [gestureStepSaving, setGestureStepSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const stepDistanceBusy = saving || gestureStepSaving

  const handleGestureStepDistanceCommit = async (next: number) => {
    if (!onSaveGestureHistoryStepDistance) return
    // 滑杆的 pointerup 与随后失焦都会回调同一个值，落盘一次就够。
    if (next === clampHistoryStepDistance(gestureHistoryStepDistance ?? GESTURE_HISTORY_STEP_DISTANCE)) return
    setGestureStepSaving(true)
    setSaveError(null)
    try {
      await onSaveGestureHistoryStepDistance(next)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : t('settings.shortcuts.saveError'))
    } finally {
      setGestureStepSaving(false)
    }
  }

  const stepDistanceControl = onSaveGestureHistoryStepDistance ? <GestureStepDistanceControl distance={clampHistoryStepDistance(gestureHistoryStepDistance ?? GESTURE_HISTORY_STEP_DISTANCE)} busy={stepDistanceBusy} onCommit={(value) => void handleGestureStepDistanceCommit(value)} /> : null

  const keyboardCards: ShortcutGuideCard[] = [
    {
      id: 'global',
      titleKey: 'settings.shortcuts.groups.global.title',
      descriptionKey: 'settings.shortcuts.groups.global.description',
      items: [
        {
          id: 'global-home',
          trigger: 'Ctrl/Cmd+Alt+H',
          titleKey: 'settings.shortcuts.items.globalHome.title',
          descriptionKey: 'settings.shortcuts.items.globalHome.description',
        },
        {
          id: 'global-theme',
          trigger: 'Ctrl/Cmd+Alt+L',
          titleKey: 'settings.shortcuts.items.globalTheme.title',
          descriptionKey: 'settings.shortcuts.items.globalTheme.description',
        },
        {
          id: 'global-capture',
          trigger: 'Ctrl/Cmd+Shift+K',
          titleKey: 'settings.shortcuts.items.globalCapture.title',
          descriptionKey: 'settings.shortcuts.items.globalCapture.description',
        },
        {
          id: 'global-browser-screenshot',
          trigger: 'Ctrl/Cmd+Shift+S',
          titleKey: 'settings.shortcuts.items.globalBrowserScreenshot.title',
          descriptionKey: 'settings.shortcuts.items.globalBrowserScreenshot.description',
        },
        {
          id: 'global-yworkbench-help',
          trigger: 'Ctrl/Cmd+Shift+L',
          titleKey: 'settings.shortcuts.items.globalYworkbenchHelp.title',
          descriptionKey: 'settings.shortcuts.items.globalYworkbenchHelp.description',
        },
        {
          id: 'global-browser-card',
          trigger: 'Ctrl+Alt+Win+Space / ⌃⌥⌘Space',
          titleKey: 'settings.shortcuts.items.globalBrowserCard.title',
          descriptionKey: 'settings.shortcuts.items.globalBrowserCard.description',
        },
        {
          id: 'global-browser-card-reset',
          trigger: 'Ctrl+Alt+Win+R / ⌃⌥⌘R',
          titleKey: 'settings.shortcuts.items.globalBrowserCardReset.title',
          descriptionKey: 'settings.shortcuts.items.globalBrowserCardReset.description',
        },
        {
          id: 'global-browser-card-pin',
          trigger: 'Ctrl+Alt+Win+P / ⌃⌥⌘P',
          titleKey: 'settings.shortcuts.items.globalBrowserCardPin.title',
          descriptionKey: 'settings.shortcuts.items.globalBrowserCardPin.description',
        },
        {
          id: 'global-recent',
          trigger: 'Ctrl/Cmd+Shift+P',
          titleKey: 'settings.shortcuts.items.globalRecent.title',
          descriptionKey: 'settings.shortcuts.items.globalRecent.description',
        },
        {
          id: 'global-routes',
          trigger: 'Ctrl/Cmd+Shift+H',
          titleKey: 'settings.shortcuts.items.globalRoutes.title',
          descriptionKey: 'settings.shortcuts.items.globalRoutes.description',
        },
        {
          id: 'home-search',
          trigger: 'Ctrl/Cmd+K',
          titleKey: 'settings.shortcuts.items.homeSearch.title',
          descriptionKey: 'settings.shortcuts.items.homeSearch.description',
        },
      ],
    },
    {
      id: 'code',
      titleKey: 'settings.shortcuts.groups.code.title',
      descriptionKey: 'settings.shortcuts.groups.code.description',
      items: [
        {
          id: 'code-view-mode',
          trigger: 'Ctrl/Cmd+Tab',
          titleKey: 'settings.shortcuts.items.codeViewMode.title',
          descriptionKey: 'settings.shortcuts.items.codeViewMode.description',
        },
        {
          id: 'code-file-history',
          trigger: 'Alt+← / Alt+→',
          titleKey: 'settings.shortcuts.items.codeFileHistory.title',
          descriptionKey: 'settings.shortcuts.items.codeFileHistory.description',
        },
        {
          id: 'code-global-search',
          trigger: 'Ctrl/Cmd+Shift+F / Ctrl/Cmd+Alt+F',
          titleKey: 'settings.shortcuts.items.codeGlobalSearch.title',
          descriptionKey: 'settings.shortcuts.items.codeGlobalSearch.description',
        },
        {
          id: 'code-find',
          trigger: 'Ctrl/Cmd+F',
          titleKey: 'settings.shortcuts.items.codeFind.title',
          descriptionKey: 'settings.shortcuts.items.codeFind.description',
        },
        {
          id: 'code-replace',
          trigger: 'Ctrl/Cmd+H',
          titleKey: 'settings.shortcuts.items.codeReplace.title',
          descriptionKey: 'settings.shortcuts.items.codeReplace.description',
        },
        {
          id: 'code-save',
          trigger: 'Ctrl/Cmd+S',
          titleKey: 'settings.shortcuts.items.codeSave.title',
          descriptionKey: 'settings.shortcuts.items.codeSave.description',
        },
        {
          id: 'code-copy-line-down',
          trigger: 'Ctrl/Cmd+D',
          titleKey: 'settings.shortcuts.items.codeCopyLineDown.title',
          descriptionKey: 'settings.shortcuts.items.codeCopyLineDown.description',
        },
        {
          id: 'code-delete-line',
          trigger: 'Ctrl/Cmd+Y',
          titleKey: 'settings.shortcuts.items.codeDeleteLine.title',
          descriptionKey: 'settings.shortcuts.items.codeDeleteLine.description',
        },
        {
          id: 'code-browser-panel',
          trigger: 'Ctrl/Cmd+B',
          titleKey: 'settings.shortcuts.items.browserPanel.title',
          descriptionKey: 'settings.shortcuts.items.browserPanel.description',
        },
        {
          id: 'code-browser-panel-fullscreen',
          trigger: 'F11',
          titleKey: 'settings.shortcuts.items.browserPanelFullscreen.title',
          descriptionKey: 'settings.shortcuts.items.browserPanelFullscreen.description',
        },
      ],
    },
    {
      id: 'learning',
      titleKey: 'settings.shortcuts.groups.learning.title',
      descriptionKey: 'settings.shortcuts.groups.learning.description',
      items: [
        {
          id: 'learning-save',
          trigger: 'Ctrl/Cmd+S',
          titleKey: 'settings.shortcuts.items.learningSave.title',
          descriptionKey: 'settings.shortcuts.items.learningSave.description',
        },
        {
          id: 'learning-left-sidebar',
          trigger: 'Ctrl/Cmd+ArrowLeft',
          titleKey: 'settings.shortcuts.items.learningLeftSidebar.title',
          descriptionKey: 'settings.shortcuts.items.learningLeftSidebar.description',
        },
        {
          id: 'learning-right-sidebar',
          trigger: 'Ctrl/Cmd+ArrowRight',
          titleKey: 'settings.shortcuts.items.learningRightSidebar.title',
          descriptionKey: 'settings.shortcuts.items.learningRightSidebar.description',
        },
        {
          id: 'learning-undo-redo',
          trigger: 'Ctrl/Cmd+Z / Ctrl/Cmd+Shift+Z / Ctrl/Cmd+Y',
          titleKey: 'settings.shortcuts.items.learningUndoRedo.title',
          descriptionKey: 'settings.shortcuts.items.learningUndoRedo.description',
        },
        {
          id: 'learning-indent',
          trigger: 'Tab / Shift+Tab',
          titleKey: 'settings.shortcuts.items.learningIndent.title',
          descriptionKey: 'settings.shortcuts.items.learningIndent.description',
        },
        {
          id: 'learning-list',
          trigger: 'Enter',
          titleKey: 'settings.shortcuts.items.learningContinueList.title',
          descriptionKey: 'settings.shortcuts.items.learningContinueList.description',
        },
      ],
    },
    {
      id: 'terminal',
      titleKey: 'settings.shortcuts.groups.terminal.title',
      descriptionKey: 'settings.shortcuts.groups.terminal.description',
      items: [
        {
          id: 'terminal-copy',
          trigger: 'Ctrl+Shift+C',
          titleKey: 'settings.shortcuts.items.terminalCopy.title',
          descriptionKey: 'settings.shortcuts.items.terminalCopy.description',
        },
        {
          id: 'terminal-paste',
          trigger: 'Ctrl+Shift+V',
          titleKey: 'settings.shortcuts.items.terminalPaste.title',
          descriptionKey: 'settings.shortcuts.items.terminalPaste.description',
        },
        {
          id: 'terminal-select-all',
          trigger: 'Ctrl+Shift+A',
          titleKey: 'settings.shortcuts.items.terminalSelectAll.title',
          descriptionKey: 'settings.shortcuts.items.terminalSelectAll.description',
        },
        {
          id: 'capture-submit',
          trigger: 'Enter / Ctrl/Cmd+Enter',
          titleKey: 'settings.shortcuts.items.captureSubmit.title',
          descriptionKey: 'settings.shortcuts.items.captureSubmit.description',
        },
        {
          id: 'capture-line-break',
          trigger: 'Shift+Enter',
          titleKey: 'settings.shortcuts.items.captureLineBreak.title',
          descriptionKey: 'settings.shortcuts.items.captureLineBreak.description',
        },
        {
          id: 'capture-close',
          trigger: 'Esc',
          titleKey: 'settings.shortcuts.items.captureClose.title',
          descriptionKey: 'settings.shortcuts.items.captureClose.description',
        },
      ],
    },
  ]

  const gestureCards: ShortcutGuideCard[] = [
    {
      id: 'gesture-global',
      titleKey: 'settings.shortcuts.groups.gestureGlobal.title',
      descriptionKey: 'settings.shortcuts.groups.gestureGlobal.description',
      items: [
        {
          id: 'gesture-back-forward',
          trigger: t('settings.shortcuts.gestureTriggers.backForward'),
          titleKey: 'settings.shortcuts.items.gestureBackForward.title',
          descriptionKey: 'settings.shortcuts.items.gestureBackForward.description',
        },
        {
          id: 'gesture-history-jump',
          trigger: t('settings.shortcuts.gestureTriggers.historyJump'),
          titleKey: 'settings.shortcuts.items.gestureHistoryJump.title',
          descriptionKey: 'settings.shortcuts.items.gestureHistoryJump.description',
          detail: stepDistanceControl,
        },
        {
          id: 'gesture-recent',
          trigger: t('settings.shortcuts.gestureTriggers.recent'),
          titleKey: 'settings.shortcuts.items.gestureRecent.title',
          descriptionKey: 'settings.shortcuts.items.gestureRecent.description',
        },
        {
          id: 'gesture-terminal-panel',
          trigger: t('settings.shortcuts.gestureTriggers.terminalPanel'),
          titleKey: 'settings.shortcuts.items.gestureTerminalPanel.title',
          descriptionKey: 'settings.shortcuts.items.gestureTerminalPanel.description',
        },
        {
          id: 'gesture-project-header',
          trigger: t('settings.shortcuts.gestureTriggers.projectHeader'),
          titleKey: 'settings.shortcuts.items.gestureProjectHeader.title',
          descriptionKey: 'settings.shortcuts.items.gestureProjectHeader.description',
        },
        {
          id: 'gesture-browser-card-reset',
          trigger: t('settings.shortcuts.gestureTriggers.browserCardReset'),
          titleKey: 'settings.shortcuts.items.gestureBrowserCardReset.title',
          descriptionKey: 'settings.shortcuts.items.gestureBrowserCardReset.description',
        },
      ],
    },
    {
      id: 'gesture-sidebar',
      titleKey: 'settings.shortcuts.groups.gestureSidebar.title',
      descriptionKey: 'settings.shortcuts.groups.gestureSidebar.description',
      items: [
        {
          id: 'gesture-code-sidebar',
          trigger: t('settings.shortcuts.gestureTriggers.codeSidebar'),
          titleKey: 'settings.shortcuts.items.gestureCodeSidebar.title',
          descriptionKey: 'settings.shortcuts.items.gestureCodeSidebar.description',
        },
        {
          id: 'gesture-learning-left-sidebar',
          trigger: t('settings.shortcuts.gestureTriggers.learningLeftSidebar'),
          titleKey: 'settings.shortcuts.items.gestureLearningLeftSidebar.title',
          descriptionKey: 'settings.shortcuts.items.gestureLearningLeftSidebar.description',
        },
        {
          id: 'gesture-learning-right-sidebar',
          trigger: t('settings.shortcuts.gestureTriggers.learningRightSidebar'),
          titleKey: 'settings.shortcuts.items.gestureLearningRightSidebar.title',
          descriptionKey: 'settings.shortcuts.items.gestureLearningRightSidebar.description',
        },
        {
          id: 'gesture-browser-panel',
          trigger: t('settings.shortcuts.gestureTriggers.browserPanel'),
          titleKey: 'settings.shortcuts.items.gestureBrowserPanel.title',
          descriptionKey: 'settings.shortcuts.items.gestureBrowserPanel.description',
        },
      ],
    },
  ]

  useEffect(() => {
    setOpenViewer(Boolean(shortcutPreferences?.quickTranscriptCaptureOpenViewer))
    setGlobalHomeBehavior(shortcutPreferences?.globalHomeShortcutBehavior ?? 'home')
    setFloatingTerminalAccelerator(shortcutPreferences?.floatingTerminalToggleAccelerator ?? 'CommandOrControl+J')
    setBrowserPanelAccelerator(shortcutPreferences?.browserPanelToggleAccelerator ?? 'CommandOrControl+B')
  }, [shortcutPreferences?.quickTranscriptCaptureOpenViewer, shortcutPreferences?.globalHomeShortcutBehavior, shortcutPreferences?.floatingTerminalToggleAccelerator, shortcutPreferences?.browserPanelToggleAccelerator])

  const handleOpenViewerChange = async (enabled: boolean) => {
    const previous = openViewer
    setOpenViewer(enabled)
    setSaving(true)
    setSaveError(null)
    try {
      await onSave({
        ...shortcutPreferences,
        quickTranscriptCaptureOpenViewer: enabled,
      })
    } catch (error) {
      setOpenViewer(previous)
      setSaveError(error instanceof Error ? error.message : t('settings.shortcuts.saveError'))
    } finally {
      setSaving(false)
    }
  }

  const handleGlobalHomeBehaviorChange = async (next: GlobalHomeShortcutBehavior) => {
    const previous = globalHomeBehavior
    setGlobalHomeBehavior(next)
    setSaving(true)
    setSaveError(null)
    try {
      await onSave({
        ...shortcutPreferences,
        globalHomeShortcutBehavior: next,
      })
    } catch (error) {
      setGlobalHomeBehavior(previous)
      setSaveError(error instanceof Error ? error.message : t('settings.shortcuts.saveError'))
    } finally {
      setSaving(false)
    }
  }

  const globalHomeBehaviorOptions: SelectOption[] = GLOBAL_HOME_SHORTCUT_BEHAVIORS.map((behavior) => ({
    value: behavior,
    label: t(`settings.shortcuts.globalHomeOptions.${GLOBAL_HOME_BEHAVIOR_OPTION_KEYS[behavior]}`),
    description: t(`settings.shortcuts.globalHomeOptionHints.${GLOBAL_HOME_BEHAVIOR_OPTION_KEYS[behavior]}`),
  }))

  const handleFloatingTerminalAcceleratorChange = async (next: FloatingTerminalToggleAccelerator) => {
    const previous = floatingTerminalAccelerator
    setFloatingTerminalAccelerator(next)
    setSaving(true)
    setSaveError(null)
    try {
      await onSave({
        ...shortcutPreferences,
        floatingTerminalToggleAccelerator: next,
      })
    } catch (error) {
      setFloatingTerminalAccelerator(previous)
      setSaveError(error instanceof Error ? error.message : t('settings.shortcuts.saveError'))
    } finally {
      setSaving(false)
    }
  }

  const floatingTerminalAcceleratorOptions: SelectOption[] = FLOATING_TERMINAL_TOGGLE_ACCELERATORS.map((accelerator) => ({
    value: accelerator,
    label: t(`settings.shortcuts.floatingTerminalOptions.${FLOATING_TERMINAL_ACCELERATOR_OPTION_KEYS[accelerator]}`),
  }))

  const handleBrowserPanelAcceleratorChange = async (next: BrowserPanelToggleAccelerator) => {
    const previous = browserPanelAccelerator
    setBrowserPanelAccelerator(next)
    setSaving(true)
    setSaveError(null)
    try {
      await onSave({
        ...shortcutPreferences,
        browserPanelToggleAccelerator: next,
      })
    } catch (error) {
      setBrowserPanelAccelerator(previous)
      setSaveError(error instanceof Error ? error.message : t('settings.shortcuts.saveError'))
    } finally {
      setSaving(false)
    }
  }

  const browserPanelAcceleratorOptions: SelectOption[] = BROWSER_PANEL_TOGGLE_ACCELERATORS.map((accelerator) => ({
    value: accelerator,
    label: t(`settings.shortcuts.browserPanelOptions.${BROWSER_PANEL_ACCELERATOR_OPTION_KEYS[accelerator]}`),
    description: t(`settings.shortcuts.browserPanelOptionHints.${BROWSER_PANEL_ACCELERATOR_OPTION_KEYS[accelerator]}`),
  }))

  return (
    <div className="space-y-8">
      <div>
        <p className="section-label mb-3">{t('settings.shortcuts.kicker')}</p>
        <h2 className="text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">{t('settings.shortcuts.title')}</h2>
        <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.description')}</p>
      </div>

      <section className="quiet-control rounded-[22px] p-5">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[color:var(--color-foreground)]">
              <Home className="h-4 w-4" strokeWidth={1.8} />
              {t('settings.shortcuts.globalHomeTitle')}
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.globalHomeDescription')}</p>
            <div className="mt-4 flex items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
              <span>{t('settings.shortcuts.globalHomeLabel')}</span>
              <Select
                ariaLabel={t('settings.shortcuts.globalHomeLabel')}
                value={globalHomeBehavior}
                options={globalHomeBehaviorOptions}
                disabled={saving}
                onChange={(value) => void handleGlobalHomeBehaviorChange(value as GlobalHomeShortcutBehavior)}
                triggerClassName="h-8 w-auto min-w-[180px] rounded-full px-3"
                textSize={12}
                minDropdownWidth={280}
                contentClassName="rounded-[16px] p-1"
                optionClassName="rounded-[12px] px-3 py-2"
              />
            </div>
            <p className="mt-2 max-w-2xl text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t(`settings.shortcuts.globalHomeOptionHints.${GLOBAL_HOME_BEHAVIOR_OPTION_KEYS[globalHomeBehavior]}`)}</p>
          </div>
        </div>
        {saveError && <p className="mt-4 text-sm text-rose-600">{saveError}</p>}
      </section>

      <section className="quiet-control rounded-[22px] p-5">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[color:var(--color-foreground)]">
              <Keyboard className="h-4 w-4" strokeWidth={1.8} />
              {t('settings.shortcuts.quickCaptureTitle')}
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.quickCaptureDescription')}</p>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
              <span>{t('settings.shortcuts.quickCaptureShortcut')}</span>
              <kbd className="rounded-full border px-2.5 py-1 font-mono text-[11px] text-[color:var(--color-foreground)]" style={{ borderColor: 'var(--color-border)' }}>
                Ctrl/Cmd+Shift+K
              </kbd>
            </div>
          </div>

          <label className="flex max-w-sm items-start gap-3 rounded-[18px] bg-[color:var(--color-card)] px-4 py-3 text-sm text-[color:var(--color-foreground)] shadow-sm">
            <input type="checkbox" checked={openViewer} disabled={saving} onChange={(event) => void handleOpenViewerChange(event.target.checked)} />
            <span>
              <span className="block font-medium">{t('settings.shortcuts.openViewerLabel')}</span>
              <span className="mt-1 block text-xs leading-5 text-[color:var(--color-muted-foreground)]">{openViewer ? t('settings.shortcuts.openViewerHint') : t('settings.shortcuts.disabledHint')}</span>
            </span>
          </label>
        </div>

        {saveError && <p className="mt-4 text-sm text-rose-600">{saveError}</p>}
      </section>

      <section className="quiet-control rounded-[22px] p-5">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[color:var(--color-foreground)]">
              <TerminalSquare className="h-4 w-4" strokeWidth={1.8} />
              {t('settings.shortcuts.floatingTerminalTitle')}
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.floatingTerminalDescription')}</p>
            <div className="mt-4 flex items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
              <span>{t('settings.shortcuts.floatingTerminalLabel')}</span>
              <Select
                ariaLabel={t('settings.shortcuts.floatingTerminalLabel')}
                value={floatingTerminalAccelerator}
                options={floatingTerminalAcceleratorOptions}
                disabled={saving}
                onChange={(value) => void handleFloatingTerminalAcceleratorChange(value as FloatingTerminalToggleAccelerator)}
                triggerClassName="h-8 w-auto min-w-[180px] rounded-full px-3"
                textSize={12}
                minDropdownWidth={200}
                contentClassName="rounded-[16px] p-1"
                optionClassName="rounded-[12px] px-3 py-2"
              />
            </div>
          </div>
        </div>
        {saveError && <p className="mt-4 text-sm text-rose-600">{saveError}</p>}
      </section>

      <section className="quiet-control rounded-[22px] p-5">
        <div className="flex flex-wrap items-start justify-between gap-5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-[color:var(--color-foreground)]">
              <PanelRight className="h-4 w-4" strokeWidth={1.8} />
              {t('settings.shortcuts.browserPanelTitle')}
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.browserPanelDescription')}</p>
            <div className="mt-4 flex items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
              <span>{t('settings.shortcuts.browserPanelLabel')}</span>
              <Select
                ariaLabel={t('settings.shortcuts.browserPanelLabel')}
                value={browserPanelAccelerator}
                options={browserPanelAcceleratorOptions}
                disabled={saving}
                onChange={(value) => void handleBrowserPanelAcceleratorChange(value as BrowserPanelToggleAccelerator)}
                triggerClassName="h-8 w-auto min-w-[180px] rounded-full px-3"
                textSize={12}
                minDropdownWidth={280}
                contentClassName="rounded-[16px] p-1"
                optionClassName="rounded-[12px] px-3 py-2"
              />
            </div>
            {/* 当前组合键的一句话说明：默认项与备选项分别是为什么，不展开下拉也能看到。 */}
            <p className="mt-2 max-w-2xl text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t(`settings.shortcuts.browserPanelOptionHints.${BROWSER_PANEL_ACCELERATOR_OPTION_KEYS[browserPanelAccelerator]}`)}</p>
          </div>
        </div>
        {saveError && <p className="mt-4 text-sm text-rose-600">{saveError}</p>}
      </section>

      <section className="space-y-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[color:var(--color-foreground)]">
            <Keyboard className="h-4 w-4" strokeWidth={1.8} />
            {t('settings.shortcuts.keyboardGuideTitle')}
          </div>
          <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.keyboardGuideDescription')}</p>
        </div>

        <div className="grid gap-4 xl:grid-cols-2">
          {keyboardCards.map((card) => (
            <ShortcutGuideCardView key={card.id} card={card} t={t} />
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-[color:var(--color-foreground)]">
            <MousePointer2 className="h-4 w-4" strokeWidth={1.8} />
            {t('settings.shortcuts.gestureGuideTitle')}
          </div>
          <p className="mt-2 text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('settings.shortcuts.gestureGuideDescription')}</p>
        </div>

        <div className="grid gap-4 xl:grid-cols-2">
          {gestureCards.map((card) => (
            <ShortcutGuideCardView key={card.id} card={card} t={t} />
          ))}
        </div>
      </section>
    </div>
  )
}

export { SettingsShortcutsPanel }
