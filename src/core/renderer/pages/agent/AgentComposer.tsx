import { AlertCircle, ArrowUp, FolderOpen, Loader2, Plus, Square } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LocalAgentContextBreakdown } from '../../../shared/localAgent/types'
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
  /** 最近一次模型调用的上下文占用（tokens）；无数据时不显示用量。 */
  contextTokens?: number | null
  /** 本次真正生效的上下文上限（tokens）；由 resolveLocalAgentContextBudget 从名义窗口派生，与主进程裁剪同源。 */
  contextBudget?: number
  /** 最近一次请求实际送出的消息条数 / 消息总条数；被裁剪时不相等。 */
  sentMessages?: number
  totalMessages?: number
  /** 运行中的步数；非运行态传 null。 */
  runningStep?: number | null
  /** 最近一次模型调用的上下文构成；无数据时只显示简单用量。 */
  contextBreakdown?: LocalAgentContextBreakdown | null
  /** 手动压缩入口（上下文卡片的按钮）。 */
  onCompressContext?: () => void
  compressingContext?: boolean
  canCompressContext?: boolean
}

function formatTokenCount(value: number): string {
  if (value < 1000) return String(value)
  const k = value / 1000
  return `${k >= 100 ? Math.round(k) : Math.round(k * 10) / 10}k`
}

const CONTEXT_SEGMENTS = [
  { key: 'systemPrompt', tone: 'bg-[color:var(--color-muted-foreground)]/35' },
  { key: 'tools', tone: 'bg-[color:var(--color-muted-foreground)]/55' },
  { key: 'messages', tone: 'bg-[color:var(--color-foreground)]/60' },
  { key: 'currentInput', tone: 'bg-[color:var(--color-foreground)]/35' },
  { key: 'other', tone: 'bg-[color:var(--color-muted-foreground)]/20' },
] as const satisfies ReadonlyArray<{ key: Exclude<keyof LocalAgentContextBreakdown, 'inputTokens'>; tone: string }>

const CONTEXT_CARD_WIDTH = 264

type ContextCardAnchor = { bottom: number; right?: number; left?: number }

function formatContextPercent(value: number, total: number): string {
  if (total <= 0 || value <= 0) return '0%'
  const percent = (value / total) * 100
  return percent < 1 ? '<1%' : `${Math.round(percent)}%`
}

type ContextCompressProps = {
  onCompress?: () => void
  compressing?: boolean
  canCompress?: boolean
}

function ContextBreakdownCard({ breakdown, total, percent, anchor, sent, sentOf, onCompress, compressing = false, canCompress = false }: { breakdown: LocalAgentContextBreakdown; total: number; percent: number; anchor: ContextCardAnchor; sent?: number; sentOf?: number } & ContextCompressProps) {
  const { t } = useI18n()
  return (
    <div
      data-agent-context-card=""
      role="dialog"
      aria-label={t('localAgent.context.title')}
      className="fixed z-[10010] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-3 text-left shadow-[var(--shadow-popover)] backdrop-blur-[14px]"
      style={{ width: CONTEXT_CARD_WIDTH, ...anchor }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.context.title')}</span>
        <span className="text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{percent}%</span>
      </div>
      <div className="mt-2.5 flex h-1 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
        {CONTEXT_SEGMENTS.map((segment) => {
          const tokens = breakdown[segment.key]
          if (tokens <= 0) return null
          return <span key={segment.key} className={segment.tone} style={{ width: `${(tokens / Math.max(breakdown.inputTokens, 1)) * 100}%` }} />
        })}
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {CONTEXT_SEGMENTS.map((segment) => (
          <div key={segment.key} className="flex items-center justify-between gap-2 text-[11px] leading-4">
            <span className="inline-flex items-center gap-1.5 text-[color:var(--color-foreground)]">
              <span className={`h-1.5 w-1.5 rounded-full ${segment.tone}`} />
              {t(`localAgent.context.${segment.key}`)}
            </span>
            <span className="tabular-nums text-[color:var(--color-muted-foreground)]">{formatContextPercent(breakdown[segment.key], total)}</span>
          </div>
        ))}
      </div>
      {sent !== undefined && sentOf !== undefined && sent < sentOf ? <div className="mt-2 text-[11px] leading-4 text-[color:var(--color-warning)]">{t('localAgent.context.sentMessages', { sent: String(sent), total: String(sentOf) })}</div> : null}
      {onCompress ? (
        <button
          type="button"
          className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-[10px] bg-[color:var(--color-accent)] text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/75 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!canCompress || compressing}
          onClick={onCompress}
        >
          {compressing ? <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} /> : null}
          {compressing ? t('localAgent.context.compressing') : t('localAgent.context.compress')}
        </button>
      ) : null}
    </div>
  )
}

function ContextMeter({ used, total, breakdown, sent, sentOf, onCompress, compressing, canCompress }: { used: number; total: number; breakdown?: LocalAgentContextBreakdown | null; sent?: number; sentOf?: number } & ContextCompressProps) {
  const { t } = useI18n()
  const percent = Math.min(100, Math.max(0, Math.round((used / Math.max(total, 1)) * 100)))
  const tone = percent >= 95 ? 'var(--color-destructive)' : percent >= 80 ? 'var(--color-warning)' : 'var(--color-muted-foreground)'
  const hasBreakdown = Boolean(breakdown && breakdown.inputTokens > 0)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<ContextCardAnchor | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const rect = triggerRef.current.getBoundingClientRect()
    const overflowLeft = rect.right - CONTEXT_CARD_WIDTH < 8
    setAnchor({
      bottom: window.innerHeight - rect.top + 8,
      ...(overflowLeft ? { left: 8 } : { right: Math.max(8, window.innerWidth - rect.right) }),
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (triggerRef.current?.contains(target) || target.closest('[data-agent-context-card]')) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-1.5 transition-colors hover:bg-[color:var(--color-accent)]/60"
        aria-label={t('localAgent.context.title')}
        aria-expanded={hasBreakdown ? open : undefined}
        title={hasBreakdown ? undefined : t('localAgent.contextUsage', { used: formatTokenCount(used), total: formatTokenCount(total), percent: String(percent) })}
        onClick={() => hasBreakdown && setOpen((current) => !current)}
      >
        <span className="h-1 w-9 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
          <span className="block h-full rounded-full transition-[width] duration-300" style={{ width: `${Math.max(percent, 6)}%`, background: tone }} />
        </span>
        <span className="text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">
          {formatTokenCount(used)}/{formatTokenCount(total)}
        </span>
      </button>
      {open && hasBreakdown && breakdown && anchor ? createPortal(<ContextBreakdownCard breakdown={breakdown} total={total} percent={percent} anchor={anchor} sent={sent} sentOf={sentOf} onCompress={onCompress} compressing={compressing} canCompress={canCompress} />, document.body) : null}
    </>
  )
}

export function AgentComposer({
  projectName,
  value,
  onChange,
  onSend,
  onStop,
  modelId,
  modelOptions,
  onModelChange,
  onManageModels,
  onOpenCapabilities,
  active,
  busy,
  error,
  autoFocus = false,
  disabled = false,
  disabledHint,
  contextTokens = null,
  contextBudget,
  sentMessages,
  totalMessages,
  runningStep = null,
  contextBreakdown = null,
  onCompressContext,
  compressingContext = false,
  canCompressContext = false,
}: AgentComposerProps) {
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

        {error ? (
          <div className="mx-1 mt-1 flex items-start gap-1.5 rounded-[10px] bg-[color:var(--color-destructive)]/10 px-2 py-1.5 text-[11px] leading-4 text-[color:var(--color-destructive)]">
            <AlertCircle className="mt-[1px] h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
            <span className="line-clamp-3 min-w-0 break-words" title={error}>
              {error}
            </span>
          </div>
        ) : null}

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
            {active && runningStep !== null ? <span className="shrink-0 text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.stepProgress', { current: String(runningStep) })}</span> : null}
            {disabledHint ? <span className="truncate text-[11px] text-[color:var(--color-muted-foreground)]">{disabledHint}</span> : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {contextTokens !== null && contextBudget ? <ContextMeter used={contextTokens} total={contextBudget} breakdown={contextBreakdown} sent={sentMessages} sentOf={totalMessages} onCompress={onCompressContext} compressing={compressingContext} canCompress={canCompressContext} /> : null}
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
