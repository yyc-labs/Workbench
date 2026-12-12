import { ArrowDownToLine, Check, ChevronDown, ChevronRight, Code2, Columns2, Eye, FileText, Folder, FolderOpen, RefreshCw, Share2, Trash2, TriangleAlert } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef, useState } from 'react'
import type { Components } from 'react-markdown'
import type { TranscriptSession, TranscriptSessionSummary, TranscriptViewerMode } from '../../../shared/types'
import { MarkdownPreviewFontSizeControl, useMarkdownPreviewFontSize } from '../../components/MarkdownPreviewFontSizeControl'
import { MarkdownPreviewSideGapControl, useMarkdownPreviewSideGap } from '../../components/MarkdownPreviewSideGapControl'
import { MonacoTextViewer } from '../../components/MonacoTextViewer'
import { ProjectRouteHeader } from '../../components/ProjectRouteHeader'
import { Button } from '../../components/ui/button'
import { useVirtualRows, VirtualRows } from '../../components/VirtualRows'
import { useBackToPreviousRoute } from '../../hooks/useBackToPreviousRoute'
import type { InterpolationValues, MessageKey, ResolvedLocale, SettingsSectionMessageKey } from '../../i18n/messages'
import { markdownPreviewZoom } from '../../lib/markdownPreviewFontSize'
import { projectDisplayName } from '../../lib/projectDisplay'
import { preloadProjectPane } from '../../lib/projectPagePreload'
import { inferLanguageFromRelativePath } from '../code/code.helpers'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { TranscriptTreeContextMenu, type TranscriptTreeContextMenuPayload } from './TranscriptTreeContextMenu'

function TranscriptModeButton({ active, disabled = false, icon, label, onClick }: { active: boolean; disabled?: boolean; icon: JSX.Element; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${active ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
      onClick={onClick}
      disabled={disabled}
      title={label}
    >
      {icon}
      {label}
    </button>
  )
}

type TranscriptPageHeaderProps = {
  project: {
    id: string
    path: string
    name: string
    customName?: string
  }
  navigateToPane: (pane: string) => void
  onOpenManualImport: () => void
  onOpenImportCurrentOutput: () => void
  hasTerminalOutput: boolean
  isImporting: boolean
  renderProjectLinksButton: () => JSX.Element
  saveErrorText?: string | null
  saveButtonDisabled: boolean
  isSavingTranscript: boolean
  onSaveTranscript: () => void
  t: (key: MessageKey | SettingsSectionMessageKey, values?: InterpolationValues) => string
  isDevReady: boolean
  isActive: boolean
}

export function TranscriptPageHeader({ project, navigateToPane, onOpenManualImport, onOpenImportCurrentOutput, hasTerminalOutput, isImporting, renderProjectLinksButton, saveErrorText, saveButtonDisabled, isSavingTranscript, onSaveTranscript, t, isDevReady, isActive }: TranscriptPageHeaderProps) {
  const goBack = useBackToPreviousRoute(`/project/${project.id}/code`)
  return (
    <ProjectRouteHeader
      title={projectDisplayName(project)}
      titleTooltip={project.path}
      titleBadge={
        isActive ? (
          <span
            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 ${isDevReady ? 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]' : 'bg-[color:var(--color-warning-background)] text-[color:var(--color-warning)]'}`}
            title={isDevReady ? t('common.running') : t('common.starting')}
            aria-label={isDevReady ? t('common.running') : t('common.starting')}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${isDevReady ? 'bg-[color:var(--color-success)]' : 'bg-[color:var(--color-warning)]'}`} />
          </span>
        ) : null
      }
      onBack={goBack}
      activePane="transcript"
      onPreloadPane={preloadProjectPane}
      onSelectPane={(pane) => {
        if (pane === 'transcript') return
        navigateToPane(pane)
      }}
      actions={
        <>
          {renderProjectLinksButton()}
          <button
            type="button"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
            onClick={onOpenManualImport}
            title={t('transcript.importPastedContent')}
            aria-label={t('transcript.importPastedContent')}
          >
            <FileText className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all ${hasTerminalOutput ? 'bg-primary text-white shadow-sm hover:bg-primary-hover' : 'cursor-not-allowed border border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)]'}`}
            onClick={onOpenImportCurrentOutput}
            disabled={!hasTerminalOutput || isImporting}
            title={hasTerminalOutput ? t('transcript.importCurrentOutputHint') : t('transcript.processOutputEmpty')}
            aria-label={t('transcript.importCurrentOutput')}
          >
            {isImporting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ArrowDownToLine className="h-3.5 w-3.5" />}
          </button>
          {saveErrorText && (
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)]" title={saveErrorText} aria-label={saveErrorText}>
              <TriangleAlert className="h-3.5 w-3.5" />
            </span>
          )}
          <Button type="button" className="h-8 w-8 shrink-0 rounded-full px-0" onClick={onSaveTranscript} disabled={saveButtonDisabled} title={`${t('common.save')} · ${t('transcript.saveShortcutHint')}`} aria-label={t('common.save')}>
            {isSavingTranscript ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
          </Button>
        </>
      }
    />
  )
}

type TranscriptListSidebarProps = {
  listStatus: 'idle' | 'loading' | 'ready' | 'error'
  summaries: TranscriptSessionSummary[]
  resolvedActiveTranscriptId?: string
  deletingTranscriptId: string | null
  transcriptCountLabel: string
  locale: ResolvedLocale
  formatDateTime: (value: number, options?: Intl.DateTimeFormatOptions) => string
  formatTranscriptSourceType: (locale: ResolvedLocale, value: string) => string
  onRefreshList: () => void
  onSelectTranscript: (transcriptId: string) => void
  onRenameTranscript: (payload: { id: string; title: string }) => void
  onDeleteTranscript: (payload: { id: string; title: string }) => void
  t: (key: MessageKey | SettingsSectionMessageKey, values?: InterpolationValues) => string
  /** plain：作为折叠轨浮层卡片内容渲染，外框与标题由卡片壳提供，不再套自己的卡片。 */
  variant?: 'card' | 'plain'
  /** 全出血页面追加的侧栏底色（project-flush-side）。 */
  className?: string
}

type TranscriptListRow = { kind: 'group'; key: string; id: string; label: string; count: number; collapsed: boolean } | { kind: 'session'; key: string; summary: TranscriptSessionSummary }

export function TranscriptListSidebar({
  listStatus,
  summaries,
  resolvedActiveTranscriptId,
  deletingTranscriptId,
  transcriptCountLabel,
  locale,
  formatDateTime,
  formatTranscriptSourceType,
  onRefreshList,
  onSelectTranscript,
  onRenameTranscript,
  onDeleteTranscript,
  t,
  variant = 'card',
  className,
}: TranscriptListSidebarProps) {
  const isPlain = variant === 'plain'
  const sourceGroups = useMemo(() => {
    const groups = new Map<
      string,
      {
        id: string
        label: string
        summaries: TranscriptSessionSummary[]
      }
    >()

    for (const summary of summaries) {
      const id = summary.sourceType
      const existing = groups.get(id)
      if (existing) {
        existing.summaries.push(summary)
        continue
      }
      groups.set(id, {
        id,
        label: formatTranscriptSourceType(locale, id),
        summaries: [summary],
      })
    }

    return Array.from(groups.values())
  }, [formatTranscriptSourceType, locale, summaries])
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    setCollapsedGroupIds((current) => {
      const validGroupIds = new Set(sourceGroups.map((group) => group.id))
      const activeGroupId = sourceGroups.find((group) => group.summaries.some((summary) => summary.id === resolvedActiveTranscriptId))?.id
      const next = new Set(Array.from(current).filter((id) => validGroupIds.has(id)))
      if (activeGroupId) {
        next.delete(activeGroupId)
      }
      if (next.size === current.size && Array.from(next).every((id) => current.has(id))) {
        return current
      }
      return next
    })
  }, [resolvedActiveTranscriptId, sourceGroups])

  const toggleSourceGroup = (groupId: string) => {
    setCollapsedGroupIds((current) => {
      const next = new Set(current)
      if (next.has(groupId)) {
        next.delete(groupId)
      } else {
        next.add(groupId)
      }
      return next
    })
  }

  const [treeContextMenu, setTreeContextMenu] = useState<TranscriptTreeContextMenuPayload | null>(null)
  const [renamingTranscriptId, setRenamingTranscriptId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const renameCancelRequestedRef = useRef(false)

  const beginRename = (summary: TranscriptSessionSummary) => {
    renameCancelRequestedRef.current = false
    setRenamingTranscriptId(summary.id)
    setRenameDraft(summary.title)
  }

  const finishRename = (summary: TranscriptSessionSummary, mode: 'commit' | 'cancel') => {
    if (renamingTranscriptId !== summary.id) return
    if (mode === 'commit') {
      const nextTitle = renameDraft.trim()
      if (nextTitle && nextTitle !== summary.title) {
        onRenameTranscript({ id: summary.id, title: nextTitle })
      }
    }
    setRenamingTranscriptId(null)
  }
  // 左栏会话列表是转录页唯一的长列表：摊平成「分组头 + 会话行」一维数组后虚拟滚动。
  // 主内容区是单篇 markdown 文档（分享快照 / 长截图 / 标题锚点都依赖完整 DOM），不做虚拟化。
  const listScrollRef = useRef<HTMLDivElement | null>(null)
  const listRows = useMemo<TranscriptListRow[]>(() => {
    const rows: TranscriptListRow[] = []
    for (const group of sourceGroups) {
      const collapsed = collapsedGroupIds.has(group.id)
      rows.push({ kind: 'group', key: `group-${group.id}`, id: group.id, label: group.label, count: group.summaries.length, collapsed })
      if (collapsed) continue
      for (const summary of group.summaries) rows.push({ kind: 'session', key: `session-${summary.id}`, summary })
    }
    return rows
  }, [collapsedGroupIds, sourceGroups])
  const listVirtualRows = useVirtualRows({
    scrollRef: listScrollRef,
    items: listRows,
    getItemKey: (row) => row.key,
    estimateSize: () => 30,
    gap: 4,
  })

  const renderListRow = (row: TranscriptListRow) => {
    if (row.kind === 'group') {
      return (
        <button type="button" className="code-tree-row font-semibold text-[color:var(--color-muted-foreground)]" style={{ paddingLeft: 10, paddingRight: 10 }} aria-expanded={!row.collapsed} onClick={() => toggleSourceGroup(row.id)} title={row.label}>
          {row.collapsed ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" />}
          {row.collapsed ? <Folder className="h-4 w-4 shrink-0 text-[color:var(--color-warning)]" /> : <FolderOpen className="h-4 w-4 shrink-0 text-[color:var(--color-warning)]" />}
          <span className="block min-w-0 flex-1 truncate">{row.label}</span>
          <span className="shrink-0 font-mono text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{row.count}</span>
        </button>
      )
    }

    const summary = row.summary
    const isActive = summary.id === resolvedActiveTranscriptId
    const isDeleting = deletingTranscriptId === summary.id
    const isRenaming = renamingTranscriptId === summary.id
    const updatedLabel = formatDateTime(summary.updatedAt, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    const rowTitle = `${summary.title}\n${t('transcript.updatedAt', { value: updatedLabel })}\n${t('transcript.refs', { count: summary.referenceCount })}`

    return (
      <div
        className="group relative min-w-0"
        onContextMenu={(event) => {
          event.preventDefault()
          setTreeContextMenu({ x: event.clientX, y: event.clientY, summary })
        }}
      >
        {isRenaming ? (
          <input
            autoFocus
            className="code-tree-row rounded-[10px] shadow-[0_0_0_2px_color-mix(in_srgb,var(--color-primary)_18%,transparent)] outline-none"
            style={{ paddingLeft: 28, paddingRight: 36, minWidth: 0, border: '1px solid var(--color-border)', background: 'var(--color-card)', color: 'var(--color-foreground)' }}
            value={renameDraft}
            onChange={(event) => setRenameDraft(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => {
              if (renameCancelRequestedRef.current) {
                renameCancelRequestedRef.current = false
                return
              }
              finishRename(summary, 'commit')
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                finishRename(summary, 'commit')
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                renameCancelRequestedRef.current = true
                setRenamingTranscriptId(null)
              }
            }}
            aria-label={t('transcript.renameTranscript')}
            title={t('transcript.renameTranscript')}
          />
        ) : (
          <button type="button" className={`code-tree-row ${isActive ? 'code-tree-row--active' : ''} disabled:cursor-not-allowed disabled:opacity-60`} style={{ paddingLeft: 28, paddingRight: 36 }} onClick={() => onSelectTranscript(summary.id)} disabled={isDeleting} title={rowTitle}>
            <span className="inline-block h-3.5 w-3.5 shrink-0" />
            <FileText className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" />
            <span className="block min-w-0 flex-1 truncate">{summary.title}</span>
            <span className="shrink-0 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{updatedLabel}</span>
          </button>
        )}
        {!isRenaming && (
          <button
            type="button"
            className={`absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[color:var(--color-muted-foreground)] opacity-0 transition-all hover:bg-[color:var(--color-destructive-background)] hover:text-[color:var(--color-destructive)] focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-60 ${isActive || isDeleting ? 'opacity-100' : 'group-hover:opacity-100'}`}
            onClick={() => onDeleteTranscript({ id: summary.id, title: summary.title })}
            disabled={isDeleting || deletingTranscriptId !== null}
            title={isDeleting ? t('transcript.deletingTranscript') : t('transcript.deleteTranscript')}
          >
            {isDeleting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>
    )
  }

  return (
    <aside className={`flex h-full w-full min-h-0 flex-col overflow-hidden ${isPlain ? '' : 'rounded-[24px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]'} ${className ?? ''}`}>
      {isPlain ? (
        <div className="flex shrink-0 items-center justify-between gap-3 px-3 pb-1">
          <p className="truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{transcriptCountLabel}</p>
          <button type="button" className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onRefreshList} title={t('settingsTranscript.refresh')}>
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <div className="border-b border-[color:var(--color-border)] px-5 py-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('transcript.listTitle')}</p>
              <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{transcriptCountLabel}</p>
            </div>
            <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onRefreshList} title={t('settingsTranscript.refresh')}>
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <div ref={listScrollRef} className={`min-h-0 flex-1 overflow-y-auto ${isPlain ? 'px-1 py-2' : 'px-3 py-3'}`}>
        {listStatus === 'loading' && summaries.length <= 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('transcript.loadingTranscripts')}</div>
        ) : listStatus === 'error' && summaries.length <= 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
            <p className="text-sm text-[color:var(--color-destructive)]">{t('transcript.failedToLoad')}</p>
            <button type="button" className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onRefreshList}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t('transcript.retry')}
            </button>
          </div>
        ) : summaries.length <= 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-5 text-center">
            <FileText className="h-10 w-10 text-[color:var(--color-muted-foreground)]/70" />
            <div>
              <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('transcript.noTranscriptYet')}</p>
              <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{t('transcript.firstTranscriptHint')}</p>
            </div>
          </div>
        ) : (
          <VirtualRows state={listVirtualRows} renderItem={renderListRow} />
        )}
      </div>

      {treeContextMenu && (
        <TranscriptTreeContextMenu x={treeContextMenu.x} y={treeContextMenu.y} summary={treeContextMenu.summary} onRename={() => beginRename(treeContextMenu.summary)} onDelete={() => onDeleteTranscript({ id: treeContextMenu.summary.id, title: treeContextMenu.summary.title })} onClose={() => setTreeContextMenu(null)} />
      )}
    </aside>
  )
}

type TranscriptMainContentProps = {
  resolvedActiveTranscriptId?: string
  session?: TranscriptSession
  effectiveMode: TranscriptViewerMode
  isNarrowViewport: boolean
  locale: ResolvedLocale
  markdownComponents: Components
  displayMarkdownText: string
  previewScrollRef: React.RefObject<HTMLDivElement>
  editorValue: string
  setEditorValue: (value: string) => void
  onSaveTranscript: (currentValue?: string) => void
  onOpenShareModal: () => void
  setTranscriptMode: (sessionId: string, mode: TranscriptViewerMode) => void
  t: (key: MessageKey | SettingsSectionMessageKey, values?: InterpolationValues) => string
  formatTranscriptSourceType: (locale: ResolvedLocale, value: string) => string
}

export function TranscriptMainContent({
  resolvedActiveTranscriptId,
  session,
  effectiveMode,
  isNarrowViewport,
  locale,
  markdownComponents,
  displayMarkdownText,
  previewScrollRef,
  editorValue,
  setEditorValue,
  onSaveTranscript,
  onOpenShareModal,
  setTranscriptMode,
  t,
  formatTranscriptSourceType,
}: TranscriptMainContentProps) {
  const [markdownPreviewSideGap, setMarkdownPreviewSideGap] = useMarkdownPreviewSideGap()
  // 与 code 页 markdown 预览共用同一份字号偏好：两处预览的字号与整体缩放完全一致。
  const [markdownPreviewFontSize, setMarkdownPreviewFontSize] = useMarkdownPreviewFontSize()

  return (
    <main className="project-flush-main flex min-h-0 min-w-0 flex-col overflow-hidden">
      {!resolvedActiveTranscriptId ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <FileText className="h-10 w-10 text-[color:var(--color-muted-foreground)]/70" />
          <div>
            <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('transcript.selectOrImport')}</p>
            <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{t('transcript.selectOrImportHint')}</p>
          </div>
        </div>
      ) : !session ? (
        <div className="flex h-full items-center justify-center text-sm text-[color:var(--color-muted-foreground)]">{t('transcript.loadingTranscript')}</div>
      ) : (
        <>
          <div className="border-b border-[color:var(--color-border)] px-6 py-5">
            <div className="flex flex-col gap-4 min-[960px]:flex-row min-[960px]:items-start min-[960px]:justify-between">
              <div className="min-w-0 min-[960px]:max-w-[min(100%,560px)]">
                <div className="flex min-w-0 items-center gap-2">
                  <h2 className="min-w-0 max-w-full flex-1 truncate whitespace-nowrap text-lg font-semibold text-[color:var(--color-foreground)] min-[960px]:max-w-[300px]">{session.title}</h2>
                  <span className="shrink-0 rounded-full border border-[color:var(--color-border)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{formatTranscriptSourceType(locale, session.sourceType)}</span>
                  <span className="shrink-0 rounded-full border border-[color:var(--color-border)] px-2.5 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('transcript.refs', { count: session.references.length })}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                {(effectiveMode === 'preview' || effectiveMode === 'split') && <MarkdownPreviewSideGapControl className="markdown-preview-number-control--header" value={markdownPreviewSideGap} onChange={setMarkdownPreviewSideGap} />}
                {(effectiveMode === 'preview' || effectiveMode === 'split') && <MarkdownPreviewFontSizeControl className="markdown-preview-number-control--header" value={markdownPreviewFontSize} onChange={setMarkdownPreviewFontSize} />}
                <button
                  type="button"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3.5 text-xs font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={onOpenShareModal}
                  disabled={effectiveMode === 'editor'}
                  title={effectiveMode === 'editor' ? t('transcript.preview') : t('transcript.shareTitle')}
                >
                  <Share2 className="h-3.5 w-3.5" />
                  {t('transcript.share')}
                </button>
                <div className="quiet-control inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] p-1">
                  <TranscriptModeButton active={effectiveMode === 'preview'} icon={<Eye className="h-3.5 w-3.5" />} label={t('transcript.preview')} onClick={() => setTranscriptMode(session.id, 'preview')} />
                  <TranscriptModeButton active={effectiveMode === 'editor'} icon={<Code2 className="h-3.5 w-3.5" />} label={t('transcript.editor')} onClick={() => setTranscriptMode(session.id, 'editor')} />
                  <TranscriptModeButton active={effectiveMode === 'split'} disabled={isNarrowViewport} icon={<Columns2 className="h-3.5 w-3.5" />} label={t('transcript.split')} onClick={() => setTranscriptMode(session.id, 'split')} />
                </div>
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-hidden">
            <div className={`grid h-full min-h-0 ${effectiveMode === 'split' ? 'min-[960px]:grid-cols-2' : 'grid-cols-1'}`}>
              {(effectiveMode === 'preview' || effectiveMode === 'split') && (
                <div ref={previewScrollRef} className="code-editor-pane code-editor-pane--preview code-markdown-preview-scroll-root min-h-0 bg-[color:var(--color-card)]" style={{ '--markdown-preview-side-gap': `${markdownPreviewSideGap}px` } as CSSProperties}>
                  {/* 预览与 code 页同源：同一套 code-markdown 样式、同一份字号缩放，不再套一层内层卡片。 */}
                  <article className="code-markdown-content code-markdown-content--viewport-scroll" style={{ zoom: markdownPreviewZoom(markdownPreviewFontSize) }}>
                    <MarkdownPreviewSurface components={markdownComponents} content={displayMarkdownText} forceRenderAllBlocks previewRootRef={previewScrollRef} />
                  </article>
                </div>
              )}

              {(effectiveMode === 'editor' || effectiveMode === 'split') && (
                <div className={`min-h-0 bg-[color:var(--color-card)] ${effectiveMode === 'split' ? 'border-t border-[color:var(--color-border)] min-[960px]:border-l min-[960px]:border-t-0' : ''}`}>
                  <MonacoTextViewer value={editorValue} filePath={`transcript/${session.id}.md`} language={inferLanguageFromRelativePath('transcript.md')} readOnly={false} onChange={setEditorValue} onSave={onSaveTranscript} modelNamespace="transcript-viewer" stickyScroll />
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </main>
  )
}
