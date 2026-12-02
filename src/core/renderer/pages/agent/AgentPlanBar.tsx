import { Check, ChevronUp, Circle, CircleDot, ListTodo, Loader2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LocalAgentPlanItem } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'

type AgentPlanBarProps = {
  plan: LocalAgentPlanItem[] | null
  /** 该计划所属 run 是否仍在进行：结束后保留计划条但标注「上一轮」。 */
  active: boolean
}

const CARD_WIDTH = 340
const CARD_GAP = 8

function PlanStatusIcon({ status, running }: { status: LocalAgentPlanItem['status']; running: boolean }) {
  if (status === 'done') return <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--color-success)]" strokeWidth={2} />
  if (status === 'in_progress') {
    // 只有 run 还在跑时才转圈；结束后换成静态「停在这一步」标记，避免看起来仍在执行。
    return running ? <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[color:var(--color-primary)]" strokeWidth={2} /> : <CircleDot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]/70" strokeWidth={1.8} />
  }
  return <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]/50" strokeWidth={1.6} />
}

/** 输入框上方的执行计划入口：点击弹出清单卡片；计划不再出现在对话流里。 */
export function AgentPlanBar({ plan, active }: AgentPlanBarProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ bottom: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const rect = triggerRef.current.getBoundingClientRect()
    setAnchor({
      bottom: window.innerHeight - rect.top + CARD_GAP,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - CARD_WIDTH - 8)),
    })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (!target) return
      if (triggerRef.current?.contains(target) || target.closest('[data-agent-plan-card]')) return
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

  if (!plan || plan.length === 0) return null
  const done = plan.filter((item) => item.status === 'done').length
  const current = plan.find((item) => item.status === 'in_progress') ?? plan.find((item) => item.status === 'pending') ?? null
  const allDone = done === plan.length

  return (
    <div className="mx-auto flex w-full max-w-[960px] items-center pb-2">
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-label={t('localAgent.plan.view')}
        className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-card)]/70 px-2.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]"
        onClick={() => setOpen((value) => !value)}
      >
        <ListTodo className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="shrink-0 font-medium tabular-nums text-[color:var(--color-foreground)]">{t('localAgent.plan.progress', { done: String(done), total: String(plan.length) })}</span>
        {!active ? <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px]">{t('localAgent.plan.previous')}</span> : null}
        {current ? (
          <>
            <span className="shrink-0 opacity-60">·</span>
            <span className="min-w-0 truncate">{current.content}</span>
          </>
        ) : allDone ? (
          <>
            <span className="shrink-0 opacity-60">·</span>
            <span className="shrink-0">{t('localAgent.plan.completed')}</span>
          </>
        ) : null}
        <ChevronUp className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.8} />
      </button>
      {open && anchor
        ? createPortal(
            <div
              data-agent-plan-card=""
              role="dialog"
              aria-label={t('localAgent.plan.title')}
              className="fixed z-[10010] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-3 text-left shadow-[var(--shadow-popover)] backdrop-blur-[14px]"
              style={{ width: CARD_WIDTH, bottom: anchor.bottom, left: anchor.left }}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.plan.title')}</span>
                <span className="text-[11px] tabular-nums text-[color:var(--color-muted-foreground)]">{`${done}/${plan.length}`}</span>
              </div>
              <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-[color:var(--color-accent)]">
                <span className="block h-full rounded-full bg-[color:var(--color-primary)]/70 transition-[width] duration-300" style={{ width: `${plan.length > 0 ? Math.round((done / plan.length) * 100) : 0}%` }} />
              </div>
              <div className="mt-2 max-h-[260px] space-y-1 overflow-y-auto pr-1">
                {plan.map((item, index) => (
                  <div key={`${item.content}-${index}`} className="flex items-start gap-2 text-[11.5px] leading-5">
                    <PlanStatusIcon status={item.status} running={active} />
                    <span className={item.status === 'done' ? 'text-[color:var(--color-muted-foreground)] line-through decoration-[color:var(--color-muted-foreground)]/50' : 'text-[color:var(--color-foreground)]'}>{item.content}</span>
                  </div>
                ))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
