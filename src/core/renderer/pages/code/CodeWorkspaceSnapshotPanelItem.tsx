import { AlertCircle, LoaderCircle } from 'lucide-react'
import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useState } from 'react'
import type { TranscriptSession } from '../../../shared/types'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { TranscriptReferencePanel } from '../transcript/TranscriptReferencePanel'
import { resolveTranscriptDrawerReference } from './code.transcriptProjectFiles'
import type { CodeWorkspacePanel } from './code.workspaceRailModel'

type WorkspaceSnapshotPanel = Extract<CodeWorkspacePanel, { kind: 'snapshot' }>

type CodeWorkspaceSnapshotPanelItemProps = {
  panel: WorkspaceSnapshotPanel
  projectId: string
  projectPath: string
  isDragging?: boolean
  onStartDrag: (event: ReactPointerEvent<HTMLElement>, panelId: string) => void
  onClose: (panelId: string) => void
  onOpenInCodePage: (relativePath: string, line?: number) => void
}

/**
 * 工作区「只读快照」面板：与转录页共用 TranscriptReferencePanel 的展示、快照来源与行定位高亮，
 * 这里只负责按 panel.referenceId 解析出 TranscriptReference。
 */
export function CodeWorkspaceSnapshotPanelItem({ panel, projectId, projectPath, isDragging = false, onStartDrag, onClose, onOpenInCodePage }: CodeWorkspaceSnapshotPanelItemProps) {
  const { t } = useI18n()
  const loadTranscriptSession = useAppStore((s) => s.loadTranscriptSession)
  const [session, setSession] = useState<TranscriptSession | null>(null)
  const [sessionSettled, setSessionSettled] = useState(false)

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

  return (
    <div className={`code-workspace-panel-item${isDragging ? ' is-dragging' : ''}`} data-workspace-panel-id={panel.id} data-workspace-panel-kind="snapshot">
      <div className="code-workspace-panel-content">
        {!sessionSettled && (
          <div className="flex h-full items-center justify-center gap-2 text-[11px] text-[color:var(--color-muted-foreground)]">
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            {t('codeWorkspace.snapshotLoading')}
          </div>
        )}
        {sessionSettled && !reference && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <AlertCircle className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
            <p className="text-xs text-[color:var(--color-foreground)]">{t('codeWorkspace.snapshotLoadFailed')}</p>
            <p className="text-[11px] text-[color:var(--color-muted-foreground)]">
              {panel.transcriptId} · {panel.referenceId}
            </p>
          </div>
        )}
        {reference && (
          <TranscriptReferencePanel projectId={projectId} projectPath={projectPath} projectName="" reference={reference} onClose={() => onClose(panel.id)} onHeaderPointerDown={(event) => onStartDrag(event, panel.id)} onOpenInCodeWorkspace={(payload) => onOpenInCodePage(payload.relativePath, payload.lineNumber)} />
        )}
      </div>
    </div>
  )
}
