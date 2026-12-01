import { Check, Copy, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { buildRequirementMetaPrompt } from '../../../shared/requirement/requirementMeta'
import { extractRequirementMetaCandidates } from '../../../shared/requirement/requirementMeta'
import type { RequirementGeneratedMeta, RequirementGenerationSource, RequirementPriority, RequirementScheduleMode } from '../../../shared/types/requirement'
import type { InterpolationValues } from '../../i18n/messages'
import { copyTextToClipboard } from '../code/code.clipboard'
import { REQUIREMENT_PRIORITY_KEYS } from './requirementPage.utils'

export type RequirementGenerationDraft = {
  title: string
  priority: RequirementPriority
  tags: string[]
  scheduleMode: RequirementScheduleMode | null
  /** 用户从 AI 原始输出里挑出来、要拼进需求正文的片段。 */
  appendedMd: string
}

type RequirementAiDraftPaneProps = {
  /** 用户写的原始描述，展示出来方便对照着改标题。 */
  description: string
  /** 有 AI 原文但没能解析成结构化结果时的原始输出。 */
  raw: string | null
  /** 生成失败时主进程按文本规则猜出来的预填值。 */
  fallback: RequirementGeneratedMeta | null
  error: string | null
  source: RequirementGenerationSource
  busy: boolean
  onSourceChange: (source: RequirementGenerationSource) => void
  onRegenerate: () => void
  onSave: (draft: RequirementGenerationDraft) => void
  onClose: () => void
  t: (key: string, values?: InterpolationValues) => string
}

const SOURCE_OPTIONS: RequirementGenerationSource[] = ['model', 'cli', 'none']
const SCHEDULE_OPTIONS: Array<RequirementScheduleMode | null> = [null, 'today', 'tonight', 'tomorrow', 'dayAfterTomorrow', 'weekend']

function toTags(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ].slice(0, 12)
}

/**
 * AI 生成失败时替掉旧弹窗的内嵌选择区：摊开 AI 原始输出让用户选内容
 * （划词可设为标题或追加进正文），解析出的候选可一键采用，字段仍可手改，保存即入列表。
 */
export function RequirementAiDraftPane({ description, raw, fallback, error, source, busy, onSourceChange, onRegenerate, onSave, onClose, t }: RequirementAiDraftPaneProps) {
  const [title, setTitle] = useState('')
  const [priority, setPriority] = useState<RequirementPriority>('normal')
  const [tagsText, setTagsText] = useState('')
  const [scheduleMode, setScheduleMode] = useState<RequirementScheduleMode | null>(null)
  const [appends, setAppends] = useState<string[]>([])
  const [selection, setSelection] = useState('')
  const [promptCopyState, setPromptCopyState] = useState<'idle' | 'busy' | 'done'>('idle')
  const [rawCopied, setRawCopied] = useState(false)

  useEffect(() => {
    if (promptCopyState !== 'done') {
      return
    }
    const timer = window.setTimeout(() => setPromptCopyState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [promptCopyState])

  useEffect(() => {
    if (!rawCopied) {
      return
    }
    const timer = window.setTimeout(() => setRawCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [rawCopied])

  useEffect(() => {
    setTitle(fallback?.title ?? '')
    setPriority(fallback?.priority ?? 'normal')
    setTagsText((fallback?.tags ?? []).join('，'))
    setScheduleMode(fallback?.scheduleMode ?? null)
    setAppends([])
    setSelection('')
  }, [fallback, description, raw, error])

  const candidates = useMemo(() => (raw ? extractRequirementMetaCandidates(raw) : []), [raw])
  const tags = toTags(tagsText)

  const captureSelection = () => {
    setSelection(window.getSelection()?.toString().trim() ?? '')
  }

  const applyCandidate = (meta: RequirementGeneratedMeta) => {
    setTitle(meta.title)
    setPriority(meta.priority)
    setTagsText(meta.tags.join('，'))
    setScheduleMode(meta.scheduleMode)
  }

  const useSelectionAsTitle = () => {
    if (!selection) return
    setTitle(selection.split(/\r?\n/)[0]?.slice(0, 60) ?? '')
    setSelection('')
  }

  const appendSelectionToBody = () => {
    if (!selection) return
    setAppends((prev) => [...prev, selection])
    setSelection('')
  }

  const handleCopyPrompt = async () => {
    if (!description.trim() || promptCopyState === 'busy') return
    setPromptCopyState('busy')
    const ok = await copyTextToClipboard(buildRequirementMetaPrompt(description)).catch(() => false)
    setPromptCopyState(ok ? 'done' : 'idle')
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-5 pt-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t(source === 'none' && !error ? 'requirement.generate.manualTitle' : 'requirement.generate.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t(source === 'none' && !error ? 'requirement.generate.manualHint' : 'requirement.generate.hint')}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCopyPrompt()}
              disabled={busy || !description.trim()}
              title={t('requirement.generate.copyPromptHint')}
              className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3.5 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {promptCopyState === 'done' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {t(promptCopyState === 'done' ? 'requirement.generate.copyPromptDone' : 'requirement.generate.copyPrompt')}
            </button>
            <button
              type="button"
              onClick={onRegenerate}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3.5 py-1.5 text-xs text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {t('requirement.generate.retry')}
            </button>
            <button
              type="button"
              onClick={() => void onSave({ title: title.trim(), priority, tags, scheduleMode, appendedMd: appends.join('\n\n') })}
              disabled={!title.trim() || busy}
              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {t('requirement.generate.save')}
            </button>
          </div>
        </div>
        {error && (
          <div className="mt-3 rounded-xl bg-[color:var(--color-background-sunken)]/70 px-3 py-2">
            <p className="text-[11px] font-medium text-[color:var(--color-warning)]">{t('requirement.generate.reason')}</p>
            <p className="mt-0.5 break-words text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{error}</p>
          </div>
        )}
      </div>

      <div className="grid min-h-0 flex-1 gap-3 overflow-y-auto px-5 py-3 md:grid-cols-[minmax(0,1fr)_300px] md:overflow-visible">
        <div className="flex min-h-[240px] flex-col gap-3 md:min-h-0">
          {candidates.length > 0 && (
            <div className="shrink-0 rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
              <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.candidatesField')}</h4>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {candidates.map((candidate) => (
                  <button
                    key={candidate.title}
                    type="button"
                    onClick={() => applyCandidate(candidate)}
                    title={`${candidate.priority} · ${candidate.tags.join(' / ')}`}
                    className={`max-w-full truncate rounded-full border px-2.5 py-1 text-[11px] transition-colors ${title === candidate.title ? 'border-transparent bg-primary text-white' : 'border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                  >
                    {candidate.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex max-h-[280px] min-h-0 shrink-0 flex-col rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <div className="flex shrink-0 items-center justify-between gap-2">
              <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.rawField')}</h4>
              <div className="flex items-center gap-1.5">
                {selection && (
                  <>
                    <button
                      type="button"
                      onClick={useSelectionAsTitle}
                      className="inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/70 px-2 py-0.5 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
                    >
                      <Check className="h-3 w-3" />
                      {t('requirement.generate.useAsTitle')}
                    </button>
                    <button
                      type="button"
                      onClick={appendSelectionToBody}
                      className="inline-flex items-center gap-1 rounded-full border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]/70 px-2 py-0.5 text-[11px] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
                    >
                      <Plus className="h-3 w-3" />
                      {t('requirement.generate.appendToBody')}
                    </button>
                  </>
                )}
                {raw && (
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextToClipboard(raw).then((ok) => {
                        if (ok) setRawCopied(true)
                      })
                    }}
                    title={t(rawCopied ? 'requirement.generate.copyRawDone' : 'requirement.generate.copyRaw')}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-card)] hover:text-[color:var(--color-foreground)]"
                  >
                    {rawCopied ? <Check className="h-3.5 w-3.5 text-[color:var(--color-success)]" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                )}
              </div>
            </div>
            {raw ? (
              <div onMouseUp={captureSelection} className="mt-1.5 min-h-0 flex-1 cursor-text select-text overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-[color:var(--color-foreground)]">
                {raw}
              </div>
            ) : (
              <p className="mt-1.5 text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t(source === 'none' && !error ? 'requirement.generate.rawManualEmpty' : 'requirement.generate.rawEmpty')}</p>
            )}
            {selection && <p className="mt-1 shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('requirement.generate.selectionHint')}</p>}
          </div>

          <div className="flex min-h-0 flex-1 flex-col rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.descriptionField')}</h4>
            <p className="mt-1.5 min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[color:var(--color-foreground)]">{description}</p>
            {appends.length > 0 && (
              <div className="mt-2 max-h-[45%] shrink-0 space-y-1.5 overflow-y-auto border-t border-[color:var(--color-border)]/40 pt-2">
                <p className="text-[11px] font-medium text-[color:var(--color-muted-foreground)]">{t('requirement.generate.appendedField')}</p>
                {appends.map((item, index) => (
                  <div key={`${index}-${item.slice(0, 24)}`} className="flex items-start gap-2 rounded-xl bg-[color:var(--color-card)]/70 px-2.5 py-1.5">
                    <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-[color:var(--color-foreground)]">{item}</p>
                    <button
                      type="button"
                      onClick={() => setAppends((prev) => prev.filter((_, i) => i !== index))}
                      aria-label={t('requirement.generate.removeAppend')}
                      className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-destructive)]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <div className="rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.titleField')}</h4>
            <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t('requirement.editor.titlePlaceholder')} className="mt-1.5 w-full bg-transparent text-sm text-[color:var(--color-foreground)] outline-none placeholder:text-[color:var(--color-muted-foreground)]" />
          </div>

          <div className="rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.tagsField')}</h4>
            <input value={tagsText} onChange={(event) => setTagsText(event.target.value)} placeholder={t('requirement.generate.tagsPlaceholder')} className="mt-1.5 w-full bg-transparent text-xs text-[color:var(--color-foreground)] outline-none placeholder:text-[color:var(--color-muted-foreground)]" />
          </div>

          <div className="rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.priorityField')}</h4>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {REQUIREMENT_PRIORITY_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPriority(key)}
                  className={`rounded-full border border-[color:var(--color-border)]/60 px-2.5 py-1 text-[11px] transition-colors ${priority === key ? 'border-transparent bg-primary text-white' : 'bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                >
                  {t(`requirement.priority.${key}`)}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.generate.scheduleField')}</h4>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {SCHEDULE_OPTIONS.map((mode) => (
                <button
                  key={mode ?? 'none'}
                  type="button"
                  onClick={() => setScheduleMode(mode)}
                  className={`rounded-full border border-[color:var(--color-border)]/60 px-2.5 py-1 text-[11px] transition-colors ${scheduleMode === mode ? 'border-transparent bg-primary text-white' : 'bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                >
                  {mode ? t(`requirement.day.${mode}`) : t('requirement.generate.unschedule')}
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-2xl bg-[color:var(--color-background-sunken)]/55 px-3 py-2.5">
            <h4 className="text-[11px] font-medium uppercase tracking-wide text-[color:var(--color-muted-foreground)]">{t('requirement.composer.sourceLabel')}</h4>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {SOURCE_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => onSourceChange(option)}
                  className={`rounded-full border border-[color:var(--color-border)]/60 px-2.5 py-1 text-[11px] transition-colors ${source === option ? 'border-transparent bg-primary text-white' : 'bg-[color:var(--color-card)]/70 text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                >
                  {t(`requirement.composer.source.${option}`)}
                </button>
              ))}
            </div>
          </div>

          <button type="button" onClick={onClose} className="self-start rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
            {t('common.close')}
          </button>
        </div>
      </div>
    </div>
  )
}
