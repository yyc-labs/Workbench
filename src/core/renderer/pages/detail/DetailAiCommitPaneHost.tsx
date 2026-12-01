import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy } from 'lucide-react'
import type { AiCommitConfig } from '../../../shared/types'
import { useI18n } from '../../i18n'
import { detectProjectEnvironment } from '../../lib/projectEnvironment'
import { useAppStore } from '../../stores/appStore'
import { DetailAiCommitPanel } from './DetailAiCommitPanel'
import { useAiCommitFlow } from './useAiCommitFlow'

type DetailAiCommitPaneHostProps = {
  projectId: string
  projectPath: string
  aiCommitConfig: AiCommitConfig | undefined
  activePane: 'code' | 'aicommit'
  onCloseProjectContextMenu: () => void
}

export function DetailAiCommitPaneHost({ projectId, projectPath, aiCommitConfig, activePane, onCloseProjectContextMenu }: DetailAiCommitPaneHostProps) {
  const { t } = useI18n()
  const toolProcessId = useMemo(() => `${projectId}::toolbox`, [projectId])
  const toolProcessStatus = useAppStore((s) => s.processes[toolProcessId]?.status ?? 'stopped')
  const startProject = useAppStore((s) => s.startProject)
  const stopProject = useAppStore((s) => s.stopProject)
  const clearOutput = useAppStore((s) => s.clearOutput)
  const environment = detectProjectEnvironment(projectPath)
  const toolboxAutoStartKeyRef = useRef<string | null>(null)
  const aiCommitFlow = useAiCommitFlow({
    projectId,
    projectPath,
    toolProcessId,
    aiCommitConfig,
  })
  const {
    aiCommitStatus,
    aiRawText,
    gitSnapshot,
    gitSnapshotLoading,
    gitSnapshotError,
    gitRepositories,
    gitRepositoriesLoading,
    gitRepositoriesError,
    selectedGitRepositoryId,
    setSelectedGitRepositoryId,
    refreshGitRepositories,
    refreshGitSnapshot,
    expandedCommitHashes,
    setExpandedCommitHashes,
    aiCommitUndo,
    aiCommitUndoAuthActive,
    aiCommitUndoAvailable,
    aiCommitUndoActionAvailable,
    aiCommitUndoRemainingSeconds,
    aiCommitUndoGraceActive,
    aiCommitUndoGraceRemainingSeconds,
    aiCommitCanceling,
    aiCommitUndoRunning,
    aiCommitUndoError,
    quickConfigOpen,
    setQuickConfigOpen,
    quickSplit,
    setQuickSplit,
    quickSplitMaxBatches,
    setQuickSplitMaxBatches,
    quickMaxBullets,
    setQuickMaxBullets,
    quickConfigPos,
    setQuickConfigPos,
    quickConfigRef,
    quickButtonRef,
    isAiEnabled,
    defaultSplit,
    defaultSplitMaxBatches,
    defaultMaxBullets,
    quickSplitMaxBatchesNumber,
    quickMaxBulletsNumber,
    handleAiCommit,
    handleCancelAiCommit,
    handleBeginUndoAiCommitAuth,
    handleCancelUndoAiCommitAuth,
    handleUndoAiCommit,
    runWithQuickConfig,
    saveQuickConfigAsDefault,
    copyCommitPrompt,
    statusText,
    aiCommitStatusResolved,
    flowNodes,
  } = aiCommitFlow

  const [quickCopyState, setQuickCopyState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  useEffect(() => {
    if (!quickConfigOpen) setQuickCopyState('idle')
  }, [quickConfigOpen])
  useEffect(() => {
    if (quickCopyState !== 'done') return
    const timer = window.setTimeout(() => setQuickCopyState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [quickCopyState])

  useEffect(() => {
    if (toolProcessStatus !== 'stopped') return
    const autoStartKey = `${projectId}\n${projectPath}\n${environment}`
    if (toolboxAutoStartKeyRef.current === autoStartKey) return
    toolboxAutoStartKeyRef.current = autoStartKey
    const toolCommand = environment === 'ubuntu' ? 'exec bash -i' : 'powershell -NoLogo -NoExit'
    const useWsl = environment === 'ubuntu'
    clearOutput(toolProcessId)
    void startProject(projectId, toolCommand, toolProcessId, useWsl)
  }, [clearOutput, environment, projectId, projectPath, startProject, toolProcessId, toolProcessStatus])

  useEffect(() => {
    return () => {
      clearOutput(toolProcessId)
      void stopProject(toolProcessId)
    }
  }, [clearOutput, stopProject, toolProcessId])

  return (
    <>
      {quickConfigOpen &&
        activePane === 'aicommit' &&
        createPortal(
          <div
            ref={quickConfigRef}
            className="fixed z-[120] w-[260px] rounded-[16px] border p-3 shadow-xl surface-card"
            style={{
              left: `${quickConfigPos.x}px`,
              top: `${quickConfigPos.y}px`,
              borderColor: 'var(--color-border)',
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            <div className="mb-3 flex items-center justify-between">
              <p className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('detail.quickAiCommitConfigTitle')}</p>
              <button className="rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={() => setQuickConfigOpen(false)}>
                {t('common.close')}
              </button>
            </div>

            <label className="mb-2 flex items-center gap-2 text-xs text-[color:var(--color-foreground)]">
              <input type="checkbox" checked={quickSplit} onChange={(e) => setQuickSplit(e.target.checked)} />
              {t('detail.quickAiCommitEnableSplitCommit')}
            </label>

            <div className="mb-3">
              <p className="mb-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.quickAiCommitSplitBatches')}</p>
              <input type="number" min={1} max={12} step={1} value={quickSplitMaxBatches} disabled={!quickSplit} onChange={(e) => setQuickSplitMaxBatches(e.target.value)} className="quiet-control h-8 w-full rounded-full border-0 px-3 text-xs text-[color:var(--color-foreground)]" />
            </div>

            <div className="mb-3">
              <p className="mb-1 text-[11px] text-[color:var(--color-muted-foreground)]">{t('detail.quickAiCommitMaxBullets')}</p>
              <div className="mb-2 flex items-center gap-1.5">
                {[8, 12, 16].map((value) => {
                  const active = quickMaxBulletsNumber === value
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${active ? 'bg-primary text-white' : 'border border-[color:var(--color-border)] text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
                      onClick={() => setQuickMaxBullets(String(value))}
                    >
                      {value}
                    </button>
                  )
                })}
              </div>
              <input type="number" min={1} max={20} step={1} value={quickMaxBullets} onChange={(e) => setQuickMaxBullets(e.target.value)} className="quiet-control h-8 w-full rounded-full border-0 px-3 text-xs text-[color:var(--color-foreground)]" placeholder="8" />
            </div>

            <div className="mb-2 text-[10px] text-[color:var(--color-muted-foreground)]">
              {t('detail.quickAiCommitDefaultSummary', {
                split: defaultSplit ? t('detail.quickAiCommitSplitOn') : t('detail.quickAiCommitSplitOff'),
                batches: defaultSplitMaxBatches,
                bullets: defaultMaxBullets,
              })}
            </div>

            <button
              type="button"
              disabled={quickCopyState === 'busy'}
              className={`mb-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-full border border-[color:var(--color-border)] text-[11px] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-60 ${quickCopyState === 'failed' ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-foreground)]'}`}
              onClick={() => {
                setQuickCopyState('busy')
                void copyCommitPrompt().then((ok) => setQuickCopyState(ok ? 'done' : 'failed'))
              }}
            >
              {quickCopyState === 'done' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {quickCopyState === 'done' ? t('detail.commitCopyPromptDone') : quickCopyState === 'failed' ? t('detail.commitCopyPromptFailed') : t('detail.commitCopyPrompt')}
            </button>

            <div className="flex items-center gap-2">
              <button className="flex-1 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-hover" onClick={() => void runWithQuickConfig()} disabled={aiCommitStatus === 'running'}>
                {t('detail.quickAiCommitRunThisTime')}
              </button>
              <button className="rounded-full border border-[color:var(--color-border)] px-3 py-1.5 text-xs text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]" onClick={() => void saveQuickConfigAsDefault()}>
                {t('detail.quickAiCommitSaveDefault')}
              </button>
            </div>
          </div>,
          document.body,
        )}

      <DetailAiCommitPanel
        projectId={projectId}
        activePane={activePane}
        flowNodes={flowNodes}
        aiRawText={aiRawText}
        statusText={statusText}
        aiCommitStatusResolved={aiCommitStatusResolved}
        gitSnapshot={gitSnapshot}
        gitSnapshotLoading={gitSnapshotLoading}
        gitSnapshotError={gitSnapshotError}
        gitRepositories={gitRepositories}
        gitRepositoriesLoading={gitRepositoriesLoading}
        gitRepositoriesError={gitRepositoriesError}
        selectedGitRepositoryId={selectedGitRepositoryId}
        onChangeGitRepository={setSelectedGitRepositoryId}
        onRefreshGitRepositories={() => void refreshGitRepositories()}
        onRefreshGitSnapshot={() => void refreshGitSnapshot()}
        expandedCommitHashes={expandedCommitHashes}
        setExpandedCommitHashes={setExpandedCommitHashes}
        aiCommitUndo={aiCommitUndo}
        aiCommitUndoAuthActive={aiCommitUndoAuthActive}
        aiCommitUndoAvailable={aiCommitUndoAvailable}
        aiCommitUndoActionAvailable={aiCommitUndoActionAvailable}
        aiCommitUndoRemainingSeconds={aiCommitUndoRemainingSeconds}
        aiCommitUndoGraceActive={aiCommitUndoGraceActive}
        aiCommitUndoGraceRemainingSeconds={aiCommitUndoGraceRemainingSeconds}
        aiCommitCanceling={aiCommitCanceling}
        aiCommitUndoRunning={aiCommitUndoRunning}
        aiCommitUndoError={aiCommitUndoError}
        aiCommitStatus={aiCommitStatus}
        isAiEnabled={isAiEnabled}
        onCopyCommitPrompt={copyCommitPrompt}
        aiAutoCommitButtonRef={quickButtonRef}
        onAiAutoCommit={() => {
          void handleAiCommit()
        }}
        onBeginUndoAiCommitAuth={() => handleBeginUndoAiCommitAuth()}
        onCancelUndoAiCommitAuth={() => handleCancelUndoAiCommitAuth()}
        onCancelAiCommit={() => {
          void handleCancelAiCommit()
        }}
        onUndoAiCommit={() => {
          void handleUndoAiCommit()
        }}
        onAiAutoCommitContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (aiCommitStatus === 'running') return
          onCloseProjectContextMenu()
          const panelWidth = 260
          const panelHeight = 320
          const x = Math.max(8, Math.min(e.clientX, window.innerWidth - panelWidth - 8))
          const y = Math.max(8, Math.min(e.clientY, window.innerHeight - panelHeight - 8))
          setQuickConfigPos({ x, y })
          setQuickConfigOpen(true)
        }}
      />
    </>
  )
}
