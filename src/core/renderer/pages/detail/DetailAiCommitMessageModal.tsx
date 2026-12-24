import { Check, Copy, GitCommitHorizontal, History, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { normalizeCommitMessageInput } from '../../../shared/aiCommit/agentCommit'
import { ModalShell } from '../../components/ModalShell'
import { Textarea } from '../../components/ui/textarea'
import { useI18n } from '../../i18n'

type CommitInputMode = 'text' | 'json'

const COMMIT_INPUT_MODE_KEY = 'app:aicommit-commit-input-mode'

function readCommitInputMode(): CommitInputMode {
  try {
    return window.localStorage.getItem(COMMIT_INPUT_MODE_KEY) === 'text' ? 'text' : 'json'
  } catch {
    return 'json'
  }
}

function writeCommitInputMode(mode: CommitInputMode): void {
  try {
    window.localStorage.setItem(COMMIT_INPUT_MODE_KEY, mode)
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

type DetailAiCommitMessageModalProps = {
  blockedReason: string | null
  commitError: string | null
  commitMessage: string
  committing: boolean
  onChangeCommitMessage: (value: string) => void
  onClose: () => void
  onCommit: () => void
  onCopyPrompt?: () => Promise<boolean>
  open: boolean
  stagedFileCount: number
  reuseTitle?: string
  onInsertReuseTitle?: () => void
}

export function DetailAiCommitMessageModal({ blockedReason, commitError, commitMessage, committing, onChangeCommitMessage, onClose, onCommit, onCopyPrompt, open, stagedFileCount, reuseTitle, onInsertReuseTitle }: DetailAiCommitMessageModalProps) {
  const { t } = useI18n()
  const commitDisabled = committing || Boolean(blockedReason) || !commitMessage.trim()
  const [promptCopyState, setPromptCopyState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle')
  const [inputMode, setInputMode] = useState<CommitInputMode>(readCommitInputMode)
  const [jsonDraft, setJsonDraft] = useState('')

  useEffect(() => {
    if (!open) setPromptCopyState('idle')
  }, [open])

  // 打开时已有文本（如 AI 生成结果回填）或可复用标题仍走文字输入；空框沿用用户上次选的模式。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 仅在弹窗打开瞬间判定初始模式，避免输入过程中被切回残留模式
  useEffect(() => {
    if (!open) return
    setInputMode(commitMessage.trim() || reuseTitle ? 'text' : readCommitInputMode())
    setJsonDraft('')
  }, [open])

  const handleJsonChange = (value: string) => {
    setJsonDraft(value)
    const formatted = normalizeCommitMessageInput(value)
    onChangeCommitMessage(formatted === value ? '' : formatted)
  }

  useEffect(() => {
    if (promptCopyState !== 'done') return
    const timer = window.setTimeout(() => setPromptCopyState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [promptCopyState])

  const handleCopyPrompt = () => {
    if (!onCopyPrompt || promptCopyState === 'busy') return
    setPromptCopyState('busy')
    void onCopyPrompt().then((ok) => setPromptCopyState(ok ? 'done' : 'failed'))
  }

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[560px]" baseZIndex={1160} ariaLabel={t('detail.commitStagedTitle')}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]">
            <GitCommitHorizontal className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="section-label mb-1">{t('detail.gitOpCommit')}</p>
            <p className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('detail.commitStagedTitle')}</p>
          </div>
        </div>
        <button
          type="button"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-50"
          onClick={onClose}
          disabled={committing}
          title={t('detail.operationConfirmClose')}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 flex-1 rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2 text-[12px] text-[color:var(--color-foreground)]">{t('detail.commitStagedDescription', { count: stagedFileCount })}</p>
        {onCopyPrompt && (
          <button
            type="button"
            onClick={handleCopyPrompt}
            disabled={promptCopyState === 'busy'}
            title={t('detail.commitCopyPromptHint')}
            className={`inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 text-[11px] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-60 ${promptCopyState === 'failed' ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-foreground)]'}`}
          >
            {promptCopyState === 'done' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {promptCopyState === 'done' ? t('detail.commitCopyPromptDone') : t('detail.commitCopyPrompt')}
          </button>
        )}
      </div>

      <div className="mt-3">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[color:var(--color-foreground)]">{t('detail.commitStagedMessageLabel')}</span>
          <div className="inline-flex items-center gap-2">
            {inputMode === 'text' && reuseTitle && onInsertReuseTitle && (
              <button
                type="button"
                onClick={onInsertReuseTitle}
                disabled={committing || Boolean(blockedReason) || commitMessage.trim().includes(reuseTitle)}
                title={reuseTitle}
                className="inline-flex h-[26px] items-center gap-1 rounded-full border border-[color:var(--color-border)] px-3 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-60"
              >
                <History className="h-3.5 w-3.5" />
                {t('detail.commitInsertReuseTitle')}
              </button>
            )}
            <div className="inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)] p-0.5" role="group" aria-label={t('detail.commitStagedInputModeLabel')}>
              {(['text', 'json'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  disabled={committing}
                  onClick={() => {
                    setInputMode(mode)
                    writeCommitInputMode(mode)
                  }}
                  className={`h-[26px] rounded-full px-3 text-[11px] transition-colors ${inputMode === mode ? 'bg-[color:var(--color-primary)]/10 font-medium text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'}`}
                >
                  {mode === 'text' ? t('detail.commitStagedInputText') : t('detail.commitStagedInputJson')}
                </button>
              ))}
            </div>
          </div>
        </div>
        {inputMode === 'text' ? (
          <Textarea autoFocus className="max-h-[50vh] min-h-[160px] resize-y px-3 py-2 text-[12px] leading-5" disabled={committing || Boolean(blockedReason)} onChange={(event) => onChangeCommitMessage(event.target.value)} placeholder={t('detail.commitStagedMessagePlaceholder')} value={commitMessage} />
        ) : (
          <>
            <Textarea autoFocus className="max-h-[50vh] min-h-[160px] resize-y px-3 py-2 font-mono text-[12px] leading-5" disabled={committing || Boolean(blockedReason)} onChange={(event) => handleJsonChange(event.target.value)} placeholder={t('detail.commitStagedJsonPlaceholder')} value={jsonDraft} />
            {jsonDraft.trim() && !commitMessage.trim() && <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.commitStagedJsonInvalid')}</p>}
            {commitMessage.trim() && (
              <div className="mt-2 rounded-[14px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
                <p className="mb-1 text-[10.5px] font-medium text-[color:var(--color-muted-foreground)]">{t('detail.commitStagedJsonPreview')}</p>
                <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-5 text-[color:var(--color-foreground)]">{commitMessage}</pre>
              </div>
            )}
          </>
        )}
      </div>

      {(commitError || blockedReason) && <p className="mt-2 rounded-[12px] border border-[color:var(--color-destructive)]/25 bg-[color:var(--color-destructive-background)] px-3 py-2 text-[11px] leading-5 text-[color:var(--color-destructive)]">{commitError || blockedReason}</p>}

      {inputMode === 'text' && !committing && !blockedReason && !commitMessage.trim() && <p className="mt-2 text-[10.5px] text-[color:var(--color-muted-foreground)]">{t('detail.commitStagedMessageRequired')}</p>}

      <div className="mt-4 flex items-center justify-end gap-2">
        <button type="button" className="quiet-control inline-flex h-9 items-center justify-center rounded-full border-0 px-4 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50" onClick={onClose} disabled={committing}>
          {t('common.cancel')}
        </button>
        <button type="button" className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-xs font-medium text-white transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50" disabled={commitDisabled} onClick={onCommit}>
          {committing ? <LoaderIcon /> : <GitCommitHorizontal className="h-3.5 w-3.5" />}
          {committing ? t('detail.commitStagedCommitting') : t('detail.commitStagedButton')}
        </button>
      </div>
    </ModalShell>
  )
}

function LoaderIcon() {
  return <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/35 border-t-white" />
}
