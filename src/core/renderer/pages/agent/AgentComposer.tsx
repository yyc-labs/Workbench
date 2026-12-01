import { ArrowUp, FolderOpen, Plus, Square } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Select, type SelectOption } from '../../components/ui/select'
import { Textarea } from '../../components/ui/textarea'
import { Tooltip } from '../../components/ui/tooltip'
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
  /** 最近一次模型调用的上下文占用（tokens）；无数据时不显示用量。 */
  contextTokens?: number | null
  /** 当前模型的上下文窗口（tokens）。 */
  contextWindow?: number
  /** 运行中的步数进度；非运行态传 null。 */
  runStep?: { current: number; max: number } | null
}

function formatTokenCount(value: number): string {
  if (value < 1000) return String(value)
  const k = value / 1000
  return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`
}

function ContextMeter({ used, total }: { used: number; total: number }) {
  const { t } = useI18n()
  const percent = Math.min(100, Math.max(0, Math.round((used / Math.max(total, 1)) * 100)))
  const tone = percent >= 95 ? 'var(--color-destructive)' : percent >= 80 ? 'var(--color-warning)' : 'var(--color-muted-foreground)'
  return (
    <Tooltip content={t('localAgent.contextUsage', { used: formatTokenCount(used), total: formatTokenCount(total), percent: String(percent) })} interactive={false}>
      <span className="inline-flex h-7 cursor-default items-center gap-1.5 rounded-full px-1.5">
        <span className="h-1 w-9 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
          <span className="block h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(percent, 6)}%`, background: tone }} />
        </span>
        <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">
          {formatTokenCount(used)}/{formatTokenCount(total)}
        </span>
      </span>
    </Tooltip>
  )
}

export function AgentComposer({ projectName, value, onChange, onSend, onStop, modelId, modelOptions, onModelChange, onManageModels, onOpenCapabilities, active, busy, error, autoFocus = false, disabled = false, disabledHint, contextTokens = null, contextWindow, runStep = null }: AgentComposerProps) {
  const { t } = useI18n()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const canSend = Boolean(value.trim()) && Boolean(modelId) && !busy && !active && !disabled && modelOptions.length > 0

  useEffect(() => {
    if (!autoFocus) return
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 52), 240)}px`
  }, [value])

  return (
    <div className="mx-auto w-full max-w-[960px]">
      <div className="rounded-[26px] border border-[color:var(--color-border)] bg-[color:var(--color-card)] px-2.5 pb-2 pt-2 shadow-[0_18px_50px_-32px_rgba(0,0,0,0.5)]">
        {projectName ? (
          <div className="flex flex-wrap items-center gap-1.5 px-1 pt-0.5 pb-1">
            <span className="inline-flex h-6 max-w-[260px] items-center gap-1.5 rounded-full text-[11px] font-medium text-[color:var(--color-muted-foreground)]">
              <FolderOpen className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              <span className="truncate">{projectName}</span>
            </span>
          </div>
        ) : null}

        <Textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={t('localAgent.inputPlaceholder')}
          textSize="sm"
          rows={2}
          disabled={active || disabled}
          className="resize-none rounded-none border-0 px-1 py-1.5 focus-visible:ring-0 focus-visible:ring-offset-0 disabled:opacity-60"
          style={{ background: 'transparent', border: 'none', boxShadow: 'none', minHeight: '52px' }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (canSend) onSend()
            }
          }}
        />

        <div className="flex items-center justify-between gap-2 px-1 pb-0.5 pt-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              onClick={onOpenCapabilities}
              title={t('localAgent.capabilities')}
              aria-label={t('localAgent.capabilities')}
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} />
            </button>
            {active && runStep ? <span className="shrink-0 text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.stepProgress', { current: String(runStep.current), max: String(runStep.max) })}</span> : null}
            {disabledHint ? <span className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">{disabledHint}</span> : null}
            {error ? (
              <span className="max-w-[420px] truncate text-[11px] text-[color:var(--color-destructive)]" title={error}>
                {error}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {contextTokens !== null && contextWindow ? <ContextMeter used={contextTokens} total={contextWindow} /> : null}
            {modelOptions.length > 0 ? (
              <Select ariaLabel={t('localAgent.model')} value={modelId} options={modelOptions} onChange={onModelChange} textSize="xs" matchTriggerWidth={false} minDropdownWidth={220} triggerClassName="h-7 px-2.5 text-[11px]" />
            ) : (
              <button type="button" className="text-[11px] text-[color:var(--color-warning)] hover:underline" onClick={onManageModels}>
                {t('localAgent.noModel')}
              </button>
            )}
            {active ? (
              <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[color:var(--color-accent)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/80" onClick={onStop} title={t('localAgent.stop')} aria-label={t('localAgent.stop')}>
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-primary text-white transition-colors hover:bg-primary-hover disabled:bg-[color:var(--color-accent)] disabled:text-[color:var(--color-muted-foreground)]"
                onClick={onSend}
                disabled={!canSend}
                title={t('localAgent.send')}
                aria-label={t('localAgent.send')}
              >
                <ArrowUp className="h-4 w-4" strokeWidth={2} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
