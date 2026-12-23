import { ChevronDown, Plus, SquareTerminal, X } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from '../../components/Terminal'
import { AgentShellMirror } from '../../components/terminal-collection/AgentShellMirror'
import { TerminalKindIcon, terminalStatusDotClass } from '../../components/terminal-collection/terminalKindPresentation'
import { useProjectTerminals } from '../../components/terminal-collection/useProjectTerminals'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, useDropdownLayer } from '../../components/ui/dropdown'
import { toast } from '../../components/ui/toast'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import type { CodeWorkspacePanel } from './code.workspaceRailModel'

type TerminalWorkspacePanel = Extract<CodeWorkspacePanel, { kind: 'terminal' }>

const SWITCHER_MENU_WIDTH = 236

type CodeWorkspaceTerminalPanelItemProps = {
  panel: TerminalWorkspacePanel
  projectId: string
  projectPath: string
  isDragging?: boolean
  onStartDrag: (event: ReactPointerEvent<HTMLElement>, panelId: string) => void
  onClose: (panelId: string) => void
  onSetProcessKey: (panelId: string, processKey: string | null) => void
  /** 被其他终端面板绑定的终端 key（同一终端不允许在两个面板同时挂载）。 */
  occupiedKeys: ReadonlySet<string>
}

export function CodeWorkspaceTerminalPanelItem({ panel, projectId, projectPath, isDragging = false, onStartDrag, onClose, onSetProcessKey, occupiedKeys }: CodeWorkspaceTerminalPanelItemProps) {
  const { t } = useI18n()
  const terminals = useProjectTerminals(projectId)
  const current = panel.processKey ? (terminals.find((terminal) => terminal.processKey === panel.processKey) ?? null) : null
  const currentKey = current?.processKey ?? null
  // 与 Ctrl+J 同源同会话：浮层正显示同一终端时由浮层驱动 pty 尺寸，页内视图保持输出/输入镜像。
  const collectionDisplayedProcessKey = useAppStore((s) => s.collectionDisplayedProcessKey)
  const stopCollectionTerminal = useAppStore((s) => s.stopCollectionTerminal)
  const resizeEnabled = currentKey === null || collectionDisplayedProcessKey !== currentKey
  const switchButtonRef = useRef<HTMLButtonElement | null>(null)
  const menuContentRef = useRef<HTMLDivElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const creatingRef = useRef(false)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  const { layout } = useDropdownLayer({
    open: menuOpen,
    onClose: closeMenu,
    triggerRef: switchButtonRef,
    contentRef: menuContentRef,
    preferredMaxHeight: 280,
    minWidth: SWITCHER_MENU_WIDTH,
    gap: 6,
    align: 'end',
    matchTriggerWidth: false,
  })

  const handleCreateTerminal = useCallback(() => {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(true)
    void useAppStore
      .getState()
      .addCollectionTerminal(projectId, projectPath, {
        reveal: false,
        onProcessKeyAllocated: (processKey) => onSetProcessKey(panel.id, processKey),
      })
      .then((key) => {
        creatingRef.current = false
        setCreating(false)
        if (!key) toast.error(t('codeFileTree.terminalLaunchFailed'))
      })
  }, [onSetProcessKey, panel.id, projectId, projectPath, t])

  const handleSelectTerminal = useCallback(
    (processKey: string) => {
      onSetProcessKey(panel.id, processKey)
    },
    [onSetProcessKey, panel.id],
  )

  // 下拉项右侧的 ×：停止该终端会话（与 Ctrl+J 列表 × 同一入口）；若是当前终端则切到下一个可用终端。
  const handleStopTerminal = useCallback(
    (processKey: string) => {
      stopCollectionTerminal(projectId, processKey)
      if (processKey !== currentKey) return
      const next = terminals.find((terminal) => terminal.processKey !== processKey && terminal.kind !== 'toolbox' && !occupiedKeys.has(terminal.processKey))
      onSetProcessKey(panel.id, next?.processKey ?? null)
    },
    [currentKey, onSetProcessKey, occupiedKeys, panel.id, projectId, stopCollectionTerminal, terminals],
  )

  const displayTitle = current?.title ?? t('codeWorkspace.terminalPanelEmptyTitle')

  return (
    <div className={`code-workspace-panel-item${isDragging ? ' is-dragging' : ''}`} data-workspace-panel-id={panel.id} data-workspace-panel-kind="terminal">
      <header className="code-workspace-panel-header">
        <div className="code-workspace-panel-title" onPointerDown={(event) => onStartDrag(event, panel.id)} title={displayTitle}>
          <TerminalKindIcon kind={current?.kind ?? 'float'} className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">{displayTitle}</span>
          {current ? <span className={`ml-0.5 h-1.5 w-1.5 shrink-0 rounded-full ${terminalStatusDotClass(current.status)}`} /> : null}
        </div>
        <Tooltip content={t('codeWorkspace.switchTerminal')} delayMs={80}>
          <button ref={switchButtonRef} type="button" aria-label={t('codeWorkspace.switchTerminal')} aria-haspopup="menu" aria-expanded={menuOpen} className="code-workspace-panel-icon-btn" onClick={() => setMenuOpen((value) => !value)}>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
        <Tooltip content={t('codeWorkspace.closeWorkspacePanel')} delayMs={80}>
          <button type="button" aria-label={t('codeWorkspace.closeWorkspacePanel')} className="code-workspace-panel-icon-btn" onClick={() => onClose(panel.id)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </header>

      <div className="code-workspace-panel-content">
        {current ? (
          current.kind === 'agent' ? (
            <AgentShellMirror key={current.processKey} slotKey={current.processKey} fallbackStatus={current.status} />
          ) : (
            <Terminal key={current.processKey} projectId={current.processKey} projectRoot={projectPath} variant="soft" resizeEnabled={resizeEnabled} />
          )
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 overflow-y-auto p-3 text-center">
            <SquareTerminal className="h-5 w-5 shrink-0 text-[color:var(--color-muted-foreground)]" />
            <p className="max-w-[240px] text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{panel.processKey ? t('codeWorkspace.terminalPanelMissing') : t('codeWorkspace.terminalPanelEmpty')}</p>
            {terminals.length > 0 ? (
              <div className="flex w-full max-w-[240px] flex-col gap-1">
                {terminals.map((terminal) => {
                  const occupiedByOther = occupiedKeys.has(terminal.processKey)
                  return (
                    <button
                      key={terminal.processKey}
                      type="button"
                      disabled={occupiedByOther}
                      title={occupiedByOther ? t('codeWorkspace.terminalInOtherPanel') : terminal.title}
                      className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-45"
                      onClick={() => handleSelectTerminal(terminal.processKey)}
                    >
                      <TerminalKindIcon kind={terminal.kind} />
                      <span className="min-w-0 flex-1 truncate">{terminal.title}</span>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${terminalStatusDotClass(terminal.status)}`} />
                    </button>
                  )
                })}
              </div>
            ) : null}
            <button type="button" className="quiet-control inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-50" disabled={creating} onClick={handleCreateTerminal}>
              <Plus className="h-3.5 w-3.5" />
              {t('terminalCollection.newTerminal')}
            </button>
          </div>
        )}
      </div>

      {menuOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuContentRef}
              role="menu"
              aria-label={t('codeWorkspace.switchTerminal')}
              className={`${dropdownSurfaceClassName} flex flex-col gap-0.5`}
              style={{
                ...dropdownSurfaceStyle,
                ...(layout ? { top: layout.top, left: layout.left, width: layout.width, maxHeight: layout.maxHeight } : { top: -9999, left: -9999, width: SWITCHER_MENU_WIDTH }),
              }}
            >
              <p className="px-2 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.switchTerminal')}</p>
              {terminals.length === 0 ? <p className="px-2 py-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('terminalCollection.emptyTerminals')}</p> : null}
              {terminals.length > 0 ? (
                <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
                  {terminals.map((terminal) => {
                    const occupiedByOther = terminal.processKey !== currentKey && occupiedKeys.has(terminal.processKey)
                    const isCurrent = terminal.processKey === currentKey
                    return (
                      <div key={terminal.processKey} className={`group flex items-center gap-0.5 rounded-[10px] pr-1 transition-colors ${isCurrent ? 'bg-[color:var(--color-accent)]' : 'hover:bg-[color:var(--color-accent)]/50'} ${occupiedByOther ? 'opacity-45' : ''}`}>
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={isCurrent}
                          disabled={occupiedByOther}
                          title={occupiedByOther ? t('codeWorkspace.terminalInOtherPanel') : terminal.title}
                          className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-[11px] text-[color:var(--color-foreground)] disabled:cursor-not-allowed"
                          onClick={() => {
                            handleSelectTerminal(terminal.processKey)
                            closeMenu()
                          }}
                        >
                          <TerminalKindIcon kind={terminal.kind} />
                          <span className="min-w-0 flex-1 truncate">{terminal.title}</span>
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${terminalStatusDotClass(terminal.status)}`} />
                        </button>
                        {terminal.kind !== 'toolbox' ? (
                          <button
                            type="button"
                            aria-label={t('terminalCollection.closeTerminal')}
                            title={t('terminalCollection.closeTerminal')}
                            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                            onClick={(event) => {
                              event.stopPropagation()
                              handleStopTerminal(terminal.processKey)
                            }}
                          >
                            <X className="h-3 w-3" />
                          </button>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              ) : null}
              <div className="mt-1 border-t border-[color:var(--color-border)] pt-1">
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-50"
                  disabled={creating}
                  onClick={() => {
                    closeMenu()
                    handleCreateTerminal()
                  }}
                >
                  <Plus className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('terminalCollection.newTerminal')}</span>
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
