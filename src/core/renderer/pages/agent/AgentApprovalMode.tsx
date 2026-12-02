import { Check, ChevronDown, CirclePlay, ShieldCheck, ShieldOff, TriangleAlert } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LocalAgentCommandPolicy } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useI18n } from '../../i18n'

export type AgentApprovalPreset = 'ask' | 'auto' | 'full'

type AgentApprovalModeProps = {
  policy: LocalAgentCommandPolicy
  onChange: (policy: AgentApprovalPreset) => void
}

const CARD_WIDTH = 332
const CARD_GAP = 8

const PRESETS: AgentApprovalPreset[] = ['ask', 'auto', 'full']

/** 输入框内的审批模式切换：每次询问 / 自动审批 / 完全访问。 */
export function AgentApprovalMode({ policy, onChange }: AgentApprovalModeProps) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ bottom: number; left: number } | null>(null)
  const [pendingPreset, setPendingPreset] = useState<AgentApprovalPreset | null>(null)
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
      if (triggerRef.current?.contains(target) || target.closest('[data-agent-approval-menu]')) return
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

  const full = policy === 'full'
  const TriggerIcon = policy === 'disabled' ? ShieldOff : full ? TriangleAlert : policy === 'ask' ? ShieldCheck : CirclePlay
  const triggerLabel = policy === 'disabled' ? t('localAgent.settings.commandPolicyDisabled') : t(`localAgent.settings.commandPolicy${policy === 'ask' ? 'Ask' : policy === 'auto' ? 'Auto' : 'Full'}`)

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-label={t('localAgent.settings.approvalMode.label')}
        className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] transition-colors hover:bg-[color:var(--color-accent)] ${full ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
        onClick={() => setOpen((value) => !value)}
      >
        <TriggerIcon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
        <span className="max-w-[96px] truncate font-medium">{triggerLabel}</span>
        <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} strokeWidth={1.8} />
      </button>
      {open && anchor
        ? createPortal(
            <div
              data-agent-approval-menu=""
              role="dialog"
              aria-label={t('localAgent.settings.approvalMode.label')}
              className="fixed z-[10010] rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] p-1.5 text-left shadow-[var(--shadow-popover)] backdrop-blur-[14px]"
              style={{ width: CARD_WIDTH, bottom: anchor.bottom, left: anchor.left }}
            >
              {PRESETS.map((preset) => {
                const selected = policy === preset
                const danger = preset === 'full'
                const Icon = preset === 'ask' ? ShieldCheck : preset === 'auto' ? CirclePlay : TriangleAlert
                return (
                  <button
                    key={preset}
                    type="button"
                    className="flex w-full items-start gap-2.5 rounded-[12px] px-2.5 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]/60"
                    onClick={() => {
                      setOpen(false)
                      if (selected) return
                      // 完全访问会直接改本机状态：先弹勾选确认，和设置页的信任边界弹窗同源。
                      if (preset === 'full') setPendingPreset('full')
                      else onChange(preset)
                    }}
                  >
                    <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${danger ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-muted-foreground)]'}`} strokeWidth={1.8} />
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[12.5px] font-medium ${danger ? 'text-[color:var(--color-destructive)]' : 'text-[color:var(--color-foreground)]'}`}>{t(`localAgent.settings.commandPolicy${preset === 'ask' ? 'Ask' : preset === 'auto' ? 'Auto' : 'Full'}`)}</span>
                      <span className={`mt-0.5 block text-[11px] leading-4 ${danger ? 'text-[color:var(--color-destructive)]/80' : 'text-[color:var(--color-muted-foreground)]'}`}>{t(`localAgent.settings.approvalMode.${preset}Desc`)}</span>
                    </span>
                    {selected ? <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={2} /> : null}
                  </button>
                )
              })}
              <div className="mt-1 border-t border-[color:var(--color-border)] px-2.5 pb-1 pt-2 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.approvalMode.appliesNext')}</div>
            </div>,
            document.body,
          )
        : null}
      <ConfirmDialog
        open={pendingPreset === 'full'}
        onClose={() => setPendingPreset(null)}
        onConfirm={() => {
          const preset = pendingPreset
          setPendingPreset(null)
          if (preset) onChange(preset)
        }}
        ariaLabel={t('localAgent.settings.trustTitle')}
        title={t('localAgent.settings.trustTitle')}
        description={t('localAgent.settings.trustFullDescription')}
        confirmLabel={t('localAgent.settings.trustConfirm')}
        riskText={t('localAgent.settings.trustRisk')}
        ackLabel={t('localAgent.settings.trustAckFull')}
      />
    </>
  )
}
