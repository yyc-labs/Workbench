import { ArrowUp, FolderOpen, Monitor, MoreHorizontal, Plus, Square } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Select, type SelectOption } from '../../components/ui/select'
import { Textarea } from '../../components/ui/textarea'
import { useI18n } from '../../i18n'

type AgentComposerProps = {
  projectName: string
  value: string
  onChange: (value: string) => void
  onSend: () => void
  onStop: () => void
  modelId: string
  modelOptions: SelectOption[]
  onModelChange: (modelId: string) => void
  onManageModels: () => void
  onOpenCapabilities: () => void
  active: boolean
  busy: boolean
  error: string | null
  autoFocus?: boolean
  disabled?: boolean
  disabledHint?: string
}

export function AgentComposer({ projectName, value, onChange, onSend, onStop, modelId, modelOptions, onModelChange, onManageModels, onOpenCapabilities, active, busy, error, autoFocus = false, disabled = false, disabledHint }: AgentComposerProps) {
  const { t } = useI18n()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const canSend = Boolean(value.trim()) && Boolean(modelId) && !busy && !active && !disabled && modelOptions.length > 0

  useEffect(() => {
    if (!autoFocus) return
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])

  return (
    <div className="mx-auto w-full max-w-[960px]">
      <div className="rounded-[26px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] p-2 shadow-[0_18px_50px_-32px_rgba(0,0,0,0.5)]">
        <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
          <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[color:var(--color-accent)]/60 px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)]">
            <Monitor className="h-3.5 w-3.5" strokeWidth={1.8} />
            {t('localAgent.thisComputer')}
          </span>
          {projectName ? (
            <span className="inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-full bg-[color:var(--color-accent)]/60 px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)]">
              <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              <span className="truncate">{projectName}</span>
            </span>
          ) : null}
          <button
            type="button"
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            onClick={onOpenCapabilities}
            title={t('localAgent.capabilities')}
            aria-label={t('localAgent.capabilities')}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>

        <Textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t('localAgent.inputPlaceholder')}
          textSize="sm"
          rows={3}
          disabled={active || disabled}
          className="min-h-[72px] resize-none border-0 bg-transparent px-2 py-2 shadow-none focus-visible:ring-0 disabled:opacity-60"
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (canSend) onSend()
            }
          }}
        />

        <div className="flex items-center justify-between gap-2 px-1 pb-1 pt-1">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onOpenCapabilities}
              title={t('localAgent.capabilities')}
              aria-label={t('localAgent.capabilities')}
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
            <span className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">{disabledHint ?? t('localAgent.requestApproval')}</span>
            {error ? (
              <span className="max-w-[420px] truncate text-[11px] text-[color:var(--color-destructive)]" title={error}>
                {error}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {modelOptions.length > 0 ? (
              <Select ariaLabel={t('localAgent.model')} value={modelId} options={modelOptions} onChange={onModelChange} textSize="xs" matchTriggerWidth={false} minDropdownWidth={220} triggerClassName="h-7 rounded-full border-0 bg-transparent px-2 text-[11px] shadow-none" />
            ) : (
              <button type="button" className="text-[11px] text-[color:var(--color-warning)] hover:underline" onClick={onManageModels}>
                {t('localAgent.noModel')}
              </button>
            )}
            {active ? (
              <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[color:var(--color-destructive)] text-white transition-opacity hover:opacity-90" onClick={onStop} title={t('localAgent.stop')} aria-label={t('localAgent.stop')}>
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-primary-hover disabled:opacity-40" onClick={onSend} disabled={!canSend} title={t('localAgent.send')} aria-label={t('localAgent.send')}>
                <ArrowUp className="h-4 w-4" strokeWidth={2} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
