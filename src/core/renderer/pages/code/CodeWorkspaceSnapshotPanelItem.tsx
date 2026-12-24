import { AlertCircle, LoaderCircle, X } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useState } from 'react'
import type { CodeSnapshotContentResult } from '../../../shared/codeSnapshot/types'
import type { TranscriptSession } from '../../../shared/types'
import { FileIcon } from '../../components/FileIcon'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { useAppStore } from '../../stores/appStore'
import { RequirementFilePreview } from '../requirements/RequirementFilePreview'
import { resolveTranscriptDrawerReference } from './code.transcriptProjectFiles'
import type { CodeWorkspacePanel } from './code.workspaceRailModel'
import type { TranscriptContentDrawerTarget } from './TranscriptContentDrawer'

type WorkspaceSnapshotPanel = Extract<CodeWorkspacePanel, { kind: 'snapshot' }>

type CodeWorkspaceSnapshotPanelItemProps = {
  panel: WorkspaceSnapshotPanel
  projectId: string
  projectPath: string
  isDragging?: boolean
  onStartDrag: (event: ReactPointerEvent<HTMLElement>, panelId: string) => void
  onClose: (panelId: string) => void
  onRevealFolder: (relativePath: string) => void
  onOpenInCodePage: (relativePath: string, line?: number) => void
  onOpenFileInWorkspace?: (relativePath: string, line?: number) => void
  onOpenTranscriptReference?: (target: TranscriptContentDrawerTarget) => void
}

function formatCapturedAt(value: number | undefined): string {
  if (!value || !Number.isFinite(value) || value <= 0) return ''
  const date = new Date(value)
  const pad = (input: number) => String(input).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 工作区「只读快照」面板：按引用加载代码快照内容，复用 RequirementFilePreview 的只读查看逻辑
 *（Markdown 预览/源码、代码只读 Monaco、行定位），不读磁盘当前文件、不可编辑。
 */
export function CodeWorkspaceSnapshotPanelItem({ panel, projectId, projectPath, isDragging = false, onStartDrag, onClose, onRevealFolder, onOpenInCodePage, onOpenFileInWorkspace, onOpenTranscriptReference }: CodeWorkspaceSnapshotPanelItemProps) {
  const { t } = useI18n()
  const loadTranscriptSession = useAppStore((s) => s.loadTranscriptSession)
  const loadSnapshotContent = useAppStore((s) => s.loadSnapshotContent)
  const [session, setSession] = useState<TranscriptSession | null>(null)
  const [sessionSettled, setSessionSettled] = useState(false)
  const [snapshot, setSnapshot] = useState<CodeSnapshotContentResult | null>(null)
  const [contentStatus, setContentStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    let cancelled = false
    setSession(null)
    setSessionSettled(false)
    void loadTranscriptSession(projectId, panel.transcriptId)
      .then((loaded) => {
        if (cancelled) return
        setSession(loaded)
      })
      .catch(() => {
        if (!cancelled) setSession(null)
      })
      .finally(() => {
        if (!cancelled) setSessionSettled(true)
      })
    return () => {
      cancelled = true
    }
  }, [loadTranscriptSession, panel.transcriptId, projectId])

  const reference = useMemo(() => (session ? resolveTranscriptDrawerReference(session, panel.referenceId) : null), [panel.referenceId, session])

  useEffect(() => {
    if (!sessionSettled || reference) return
    setSnapshot(null)
    setContentStatus('error')
  }, [reference, sessionSettled])

  useEffect(() => {
    if (!reference) return
    let cancelled = false
    setSnapshot(null)
    setContentStatus('loading')
    void loadSnapshotContent(reference.refKey, { projectId, relativePath: reference.relativePath })
      .then((result) => {
        if (cancelled) return
        setSnapshot(result)
        setContentStatus(result && typeof result.content === 'string' ? 'ready' : 'error')
      })
      .catch(() => {
        if (!cancelled) setContentStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [loadSnapshotContent, projectId, reference])

  const filePath = reference?.relativePath ?? panel.relativePath
  const displayTitle = reference ? `${fileNameFromRelativePath(reference.relativePath)}:${reference.lineNumber ?? 1}` : fileNameFromRelativePath(filePath)
  const sourceLabel = (() => {
    if (!snapshot) return t('codeWorkspace.snapshotLoading')
    if (snapshot.source === 'snapshot') return t('referenceDrawer.sourceSnapshot', { date: formatCapturedAt(snapshot.capturedAt) || '—' })
    if (snapshot.captureState === 'pending') return t('referenceDrawer.sourcePending')
    if (snapshot.captureState === 'skipped') return t('referenceDrawer.sourceNotCaptured')
    if (snapshot.captureState === 'failed' || snapshot.source === 'snapshot-corrupt') return t('referenceDrawer.sourceCorrupt')
    return t('referenceDrawer.sourceLive')
  })()
  const revealLine = useMemo(() => (reference ? { line: reference.lineNumber ?? 1, token: 1 } : null), [reference])
  const snapshotContent = contentStatus === 'ready' && snapshot && typeof snapshot.content === 'string' ? snapshot.content : null
  const contentOverride = useMemo(() => (snapshotContent != null ? { content: snapshotContent, capturedAt: snapshot?.capturedAt } : null), [snapshot?.capturedAt, snapshotContent])

  return (
    <div className={`code-workspace-panel-item${isDragging ? ' is-dragging' : ''}`} data-workspace-panel-id={panel.id} data-workspace-panel-kind="snapshot">
      <header className="code-workspace-panel-header">
        <div className="code-workspace-panel-title" onPointerDown={(event) => onStartDrag(event, panel.id)} title={`${filePath} · ${sourceLabel}`}>
          <FileIcon path={filePath} className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">{displayTitle}</span>
          <span className="shrink-0 rounded-full border border-[color:var(--color-border)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.snapshotReadOnlyBadge')}</span>
        </div>
        <Tooltip content={t('codeWorkspace.closeWorkspacePanel')} delayMs={80}>
          <button type="button" aria-label={t('codeWorkspace.closeWorkspacePanel')} className="code-workspace-panel-icon-btn" onClick={() => onClose(panel.id)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </header>

      <div className="code-workspace-panel-content">
        {contentStatus === 'loading' && (
          <div className="flex h-full items-center justify-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            {t('codeWorkspace.snapshotLoading')}
          </div>
        )}
        {contentStatus === 'error' && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <AlertCircle className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
            <p className="text-xs text-[color:var(--color-foreground)]">{t('codeWorkspace.snapshotLoadFailed')}</p>
            <p className="text-[11px] text-[color:var(--color-muted-foreground)]">{sessionSettled && !reference ? `${panel.transcriptId} · ${panel.referenceId}` : filePath}</p>
          </div>
        )}
        {contentStatus === 'ready' && contentOverride && (
          <RequirementFilePreview
            projectId={projectId}
            projectPath={projectPath}
            relativePath={filePath}
            revealLine={revealLine}
            contentOverride={contentOverride}
            onRevealFolder={onRevealFolder}
            onOpenInCodePage={onOpenInCodePage}
            onOpenFile={(targetPath, line) => onOpenInCodePage(targetPath, line)}
            onOpenFileInWorkspace={onOpenFileInWorkspace}
            onOpenInContentArea={(targetPath, _rootRelativeFallback, line) => onOpenInCodePage(targetPath, line)}
            onOpenTranscriptReference={onOpenTranscriptReference}
            t={t}
          />
        )}
      </div>
    </div>
  )
}
