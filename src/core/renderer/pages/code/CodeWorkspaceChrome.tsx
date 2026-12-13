import { Code2, Globe, PanelLeftOpen, Save, SquareTerminal, Star, X, Zap } from 'lucide-react'
import { AppHeaderPortal } from '../../app/AppHeaderSlots'
import { ModalShell } from '../../components/ModalShell'
import type { ProjectPanePreload } from '../../components/ProjectPaneTabs'
import { TerminalsQuickCard } from '../../components/terminal-collection/TerminalsQuickCard'
import type { UrlPopoverItem } from '../../components/UrlPopover'
import { useI18n } from '../../i18n'
import type { ProjectQuickFolder } from '../../../shared/types'
import { CodeFileQuickCard } from './CodeFileQuickCard'
import { ProjectQuickFoldersCard } from './ProjectQuickFoldersCard'
import type { DiscardUnsavedConfirmState } from './useCodeFileState'

type CodeWorkspaceChromeProps = {
  activeRelativePath: string | null
  activePane: 'code' | 'aicommit'
  discardUnsavedConfirm: DiscardUnsavedConfirmState
  isActiveFileFavorite: boolean
  isDirty: boolean
  isExplorerOpen: boolean
  isNarrowViewport: boolean
  onHandleSave: () => void
  onOpenEditorSearch: (mode: 'find' | 'replace') => void
  onOpenFirstProjectLink?: () => void
  onPreloadPane?: ProjectPanePreload
  onStartAndOpenDevUrl?: () => void | Promise<unknown>
  onOpenStartupLogs?: () => void
  onOpenTranscript?: () => void
  onOpenSessions?: () => void
  onOpenProjectLinksManager?: () => void
  onOpenRunTasks?: () => void
  runTasksActive?: boolean
  /** 当前项目 id：终端按钮悬浮快捷卡（单项目模式）的数据源。 */
  projectId?: string
  /** 唤起终端集合面板（Ctrl+J）并聚焦当前项目。 */
  onRevealTerminalPanel?: () => void
  /** 集合面板可见且正聚焦当前项目（按钮激活态）。 */
  terminalPanelActive?: boolean
  terminalRunningCount?: number
  /** 开合内置浏览器面板（Ctrl+B）。 */
  onToggleBrowserPanel?: () => void
  /** 浏览器面板可见（按钮激活态）。 */
  browserPanelActive?: boolean
  onResolveDiscardUnsavedConfirm: (proceed: boolean) => void
  onSetExplorerOpen: React.Dispatch<React.SetStateAction<boolean>>
  onSwitchPane?: (pane: 'code' | 'aicommit') => void
  onToggleFavorite: (relativePath: string) => void
  quickFilePaths: string[]
  quickFavorites: string[]
  quickRecents: string[]
  onQuickOpenFile: (relativePath: string) => void
  onQuickToggleFavorite: (relativePath: string) => void
  onQuickRemovePath: (relativePath: string) => void
  quickFolders: ProjectQuickFolder[]
  onActivateQuickFolder: (folder: ProjectQuickFolder) => void
  onManageQuickFolders: () => void
  projectHeaderCollapsed: boolean
  projectDevUrlActionVisible?: boolean
  projectDevUrlPending?: boolean
  projectDevUrlReady?: boolean
  projectLinkItems: UrlPopoverItem[]
  hasProjectDocLinks?: boolean
  projectLinkTagOptions?: ReadonlyArray<{ value: string; label: string }>
  projectName?: string
  saveStatus: 'idle' | 'saving' | 'saved' | 'error'
  saveText: string
  showEditorSearchActions: boolean
  viewMode: 'files' | 'search'
}

export function CodeWorkspaceChrome({
  activeRelativePath,
  activePane,
  discardUnsavedConfirm,
  isActiveFileFavorite,
  isDirty,
  isExplorerOpen,
  isNarrowViewport,
  onHandleSave,
  onOpenEditorSearch,
  onOpenFirstProjectLink,
  onPreloadPane,
  onStartAndOpenDevUrl,
  onOpenStartupLogs,
  onOpenTranscript,
  onOpenSessions,
  onOpenProjectLinksManager,
  onOpenRunTasks,
  runTasksActive = false,
  projectId,
  onRevealTerminalPanel,
  terminalPanelActive = false,
  terminalRunningCount = 0,
  onToggleBrowserPanel,
  browserPanelActive = false,
  onResolveDiscardUnsavedConfirm,
  onSetExplorerOpen,
  onSwitchPane,
  onToggleFavorite,
  quickFilePaths,
  quickFavorites,
  quickRecents,
  onQuickOpenFile,
  onQuickToggleFavorite,
  onQuickRemovePath,
  quickFolders,
  onActivateQuickFolder,
  onManageQuickFolders,
  projectHeaderCollapsed,
  projectDevUrlActionVisible = false,
  projectDevUrlPending = false,
  projectDevUrlReady = false,
  projectLinkItems,
  hasProjectDocLinks = false,
  projectLinkTagOptions = [],
  projectName,
  saveStatus,
  saveText,
  showEditorSearchActions,
  viewMode,
}: CodeWorkspaceChromeProps) {
  const { t } = useI18n()
  return (
    <>
      {activePane === 'code' && activeRelativePath && (
        <AppHeaderPortal slot="meta">
          <span className="window-titlebar__meta-file" title={activeRelativePath}>
            {activeRelativePath}
          </span>
        </AppHeaderPortal>
      )}

      {activePane === 'code' && (
        <AppHeaderPortal slot="actions">
          {viewMode === 'files' && activeRelativePath && (
            <button
              type="button"
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors ${
                isActiveFileFavorite ? 'border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]' : 'border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
              }`}
              onClick={() => onToggleFavorite(activeRelativePath)}
              title={isActiveFileFavorite ? t('codeWorkspace.removeFavorite') : t('codeWorkspace.addFavorite')}
              aria-label={isActiveFileFavorite ? t('codeWorkspace.removeFavorite') : t('codeWorkspace.addFavorite')}
            >
              <Star className={`h-3.5 w-3.5 ${isActiveFileFavorite ? 'fill-current' : ''}`} />
            </button>
          )}
          <CodeFileQuickCard activeRelativePath={activeRelativePath} filePaths={quickFilePaths} favorites={quickFavorites} recents={quickRecents} onOpenFile={onQuickOpenFile} onToggleFavorite={onQuickToggleFavorite} onRemovePath={onQuickRemovePath}>
            <button
              type="button"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
              title={t('codeWorkspace.quickFileDrawer')}
              aria-label={t('codeWorkspace.quickFileDrawer')}
            >
              <PanelLeftOpen className="h-3.5 w-3.5" />
            </button>
          </CodeFileQuickCard>
          <ProjectQuickFoldersCard folders={quickFolders} onActivate={onActivateQuickFolder} onManage={onManageQuickFolders}>
            <button
              type="button"
              className="quiet-control inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
              title={t('codeWorkspace.quickFoldersTitle')}
              aria-label={t('codeWorkspace.quickFoldersTitle')}
            >
              <Zap className="h-3.5 w-3.5" />
            </button>
          </ProjectQuickFoldersCard>
          {isNarrowViewport && (
            <button
              type="button"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
              onClick={() => onSetExplorerOpen((prev) => !prev)}
              title={isExplorerOpen ? t('codeWorkspace.switchToEditor') : viewMode === 'search' ? t('codeWorkspace.openSearchPanel') : t('codeWorkspace.openFileExplorer')}
              aria-label={isExplorerOpen ? t('codeWorkspace.switchToEditor') : viewMode === 'search' ? t('codeWorkspace.openSearchPanel') : t('codeWorkspace.openFileExplorer')}
            >
              <Code2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onRevealTerminalPanel && (
            <TerminalsQuickCard projectId={projectId}>
              <button
                type="button"
                className={`quiet-control relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] transition-colors hover:bg-[color:var(--color-accent)] ${
                  terminalPanelActive ? 'text-primary' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'
                }`}
                onClick={onRevealTerminalPanel}
                title={`${t('terminalCollection.title')} (Ctrl+J)`}
                aria-label={t('terminalCollection.title')}
              >
                <SquareTerminal className="h-3.5 w-3.5" />
                {terminalRunningCount > 0 && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-[color:var(--color-success)]" />}
              </button>
            </TerminalsQuickCard>
          )}
          {onToggleBrowserPanel && isNarrowViewport && (
            <button
              type="button"
              className={`quiet-control inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] transition-colors hover:bg-[color:var(--color-accent)] ${browserPanelActive ? 'text-primary' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
              onClick={onToggleBrowserPanel}
              title={`${t('codeWorkspace.browserPanelTitle')} (Ctrl+B)`}
              aria-label={t('codeWorkspace.browserPanelTitle')}
            >
              <Globe className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all ${saveStatus === 'saving' ? 'border text-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]' : 'bg-primary text-white shadow-sm hover:bg-primary-hover disabled:opacity-50'}`}
            onClick={onHandleSave}
            disabled={!activeRelativePath || !isDirty || saveStatus === 'saving'}
            title={saveText}
            aria-label={saveText}
          >
            <Save className="h-3.5 w-3.5" />
          </button>
        </AppHeaderPortal>
      )}

      <ModalShell open={Boolean(discardUnsavedConfirm)} onClose={() => onResolveDiscardUnsavedConfirm(false)} widthClassName="max-w-[440px]" baseZIndex={1100} ariaLabel={t('codeWorkspace.unsavedAria')}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <p className="section-label mb-1">{t('codeWorkspace.unsavedTitle')}</p>
            <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('codeWorkspace.unsavedCurrentFile')}</p>
          </div>
          <button type="button" className="flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={() => onResolveDiscardUnsavedConfirm(false)} title={t('common.close')}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2 text-[12px] text-[color:var(--color-foreground)]">
          {discardUnsavedConfirm?.forceReload ? t('codeWorkspace.unsavedForceReload') : t('codeWorkspace.unsavedSwitchFile', { path: discardUnsavedConfirm?.nextRelativePath ?? t('codeWorkspace.chooseFileToStart') })}
        </p>
        <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.unsavedHint')}</p>
        <div className="mt-4 flex items-center justify-end gap-2">
          <button type="button" className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={() => onResolveDiscardUnsavedConfirm(false)}>
            {t('common.cancel')}
          </button>
          <button type="button" className="inline-flex h-9 items-center justify-center rounded-full bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary-hover" onClick={() => onResolveDiscardUnsavedConfirm(true)}>
            {t('codeWorkspace.discardAndContinue')}
          </button>
        </div>
      </ModalShell>
    </>
  )
}
