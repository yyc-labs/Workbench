import { ArrowLeftRight, Check, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AgentHistoryHandoffMode, AgentHistoryHandoffRecord } from '../../../shared/types/agentHistoryHandoff'
import { Checkbox } from '../../components/ui/checkbox'
import { Select } from '../../components/ui/select'
import { Textarea } from '../../components/ui/textarea'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'

interface HandoffDialogProps {
  onClose: () => void
  sourceAgent: string
  sourceSessionKey: string
  projectId: string
  /** Enabled provider ids (built-in + dynamic), source excluded. */
  targetOptions: { id: string; name: string; autoApproveSupported?: boolean; launchSupported?: boolean }[]
  onCreated: (record: AgentHistoryHandoffRecord | null) => void
  /** 打包进行中状态上报，宿主据此锁住浮层的外点/Esc 关闭。 */
  onWorkingChange?: (working: boolean) => void
}

/** 转交卡片：挂在会话页右 rail「转交」按钮左侧，非模态。 */
export function HandoffDialog({ onClose, sourceAgent, sourceSessionKey, projectId, targetOptions, onCreated, onWorkingChange }: HandoffDialogProps) {
  const { t } = useI18n()
  const [target, setTarget] = useState<string>('')
  const [mode, setMode] = useState<AgentHistoryHandoffMode>('focused')
  const [autoApprove, setAutoApprove] = useState(false)
  const [note, setNote] = useState('')
  const [state, setState] = useState<'idle' | 'working' | 'done'>('idle')
  const [result, setResult] = useState<{ ok: boolean; reason?: string; record?: AgentHistoryHandoffRecord } | null>(null)
  const locked = state === 'working'

  useEffect(() => {
    onWorkingChange?.(locked)
    return () => {
      // 打包中途卡片被卸载（如切换会话）时解锁宿主浮层，避免死锁。
      if (locked) onWorkingChange?.(false)
    }
  }, [locked, onWorkingChange])

  const options = targetOptions.filter((option) => option.id !== sourceAgent)
  const activeTarget = target && options.some((option) => option.id === target) ? target : (options[0]?.id ?? '')
  // 免确认参数由 provider 的拉起模板声明；未声明的目标勾了也不会生效，所以直接禁用而不是悄悄忽略。
  const autoApproveSupported = options.find((option) => option.id === activeTarget)?.autoApproveSupported ?? false
  // 仅桌面端的目标没有命令行入口：上下文包照样生成，但要用户复制加载提示手动贴进去。
  const manualOnlyTarget = options.find((option) => option.id === activeTarget)?.launchSupported === false
  const handleTargetChange = (value: string) => {
    setTarget(value)
    if (!options.find((option) => option.id === value)?.autoApproveSupported) setAutoApprove(false)
  }

  const submit = async () => {
    if (!activeTarget || state === 'working') return
    setState('working')
    try {
      const response = await window.electronAPI.createAgentHistoryHandoff({
        sourceProjectId: projectId,
        sourceSessionKey,
        targetAgent: activeTarget,
        targetProjectId: projectId,
        mode,
        autoApprove,
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      if (response.ok) {
        setResult({ ok: true, record: response.record })
        setState('done')
        onCreated(response.record)
      } else {
        setResult({ ok: false, reason: response.reason })
        setState('done')
        onCreated(null)
      }
    } catch (error) {
      setResult({ ok: false, reason: error instanceof Error ? error.message : 'failed' })
      setState('done')
      onCreated(null)
    }
  }

  const modeCards: { value: AgentHistoryHandoffMode; title: string; description: string }[] = [
    { value: 'focused', title: t('agentHistory.handoffDialog.modeFocused'), description: t('agentHistory.handoffDialog.modeFocusedDesc') },
    { value: 'full', title: t('agentHistory.handoffDialog.modeFull'), description: t('agentHistory.handoffDialog.modeFullDesc') },
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col px-4 py-3">
      <div className="flex shrink-0 items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-[11px] bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]">
          <ArrowLeftRight className="h-4 w-4" strokeWidth={1.8} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.handoffDialog.title')}</h3>
          <p className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffDialog.subtitle', { agent: sourceAgent })}</p>
        </div>
      </div>

      <div className="mt-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffDialog.target')}</span>
          {options.length > 0 ? (
            <Select ariaLabel={t('agentHistory.handoffDialog.target')} value={activeTarget} textSize={13} triggerClassName="h-9 rounded-xl px-3" options={options.map((option) => ({ value: option.id, label: option.name }))} onChange={handleTargetChange} />
          ) : (
            <p className="text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffDialog.noTargets')}</p>
          )}
          {manualOnlyTarget && <span className="text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffDialog.manualTargetDesc')}</span>}
        </label>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffDialog.mode')}</span>
          <div className="grid grid-cols-2 gap-2">
            {modeCards.map((card) => (
              <button
                key={card.value}
                type="button"
                className={`rounded-[14px] border px-3 py-2.5 text-left transition-colors ${mode === card.value ? 'border-[color:var(--color-primary)] bg-[color:var(--color-accent)]/70' : 'border-[color:var(--color-border)]/70 hover:bg-[color:var(--color-accent)]/40'}`}
                onClick={() => setMode(card.value)}
              >
                <span className="flex items-center gap-1.5 text-[13px] font-medium text-[color:var(--color-foreground)]">
                  {card.title}
                  {mode === card.value && <Check className="h-3.5 w-3.5 text-[color:var(--color-primary)]" />}
                </span>
                <span className="mt-1 block text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{card.description}</span>
              </button>
            ))}
          </div>
        </div>

        <div className={`rounded-[14px] border px-3 py-2.5 ${autoApproveSupported ? 'border-[color:var(--color-border)]/70' : 'border-[color:var(--color-border)]/40'}`}>
          <label className="flex cursor-pointer items-start gap-2">
            <Checkbox className="mt-0.5 h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={autoApprove} disabled={!autoApproveSupported || state === 'working'} onChange={(event) => setAutoApprove(event.target.checked)} />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-[color:var(--color-foreground)]">{t('agentHistory.handoffDialog.autoApprove')}</span>
              <span className="mt-0.5 block text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{autoApproveSupported ? t('agentHistory.handoffDialog.autoApproveDesc') : t('agentHistory.handoffDialog.autoApproveUnavailable')}</span>
            </span>
          </label>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffDialog.note')}</span>
          <Textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder={t('agentHistory.handoffDialog.notePlaceholder')} rows={4} className="quiet-control rounded-xl text-[13px]" />
        </label>

        {state === 'done' && result && (
          <p className={`rounded-[12px] px-3 py-2 text-xs ${result.ok ? 'bg-[color:var(--color-accent)]/70 text-[color:var(--color-foreground)]' : 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)]'}`}>
            {result.ok && result.record
              ? result.record.mechanism === 'manual'
                ? t('agentHistory.handoffDialog.manualHint', { target: result.record.targetAgent })
                : t('agentHistory.handoffDialog.deliveredHint', { target: result.record.targetAgent })
              : t('agentHistory.handoffDialog.failed', { reason: result.reason ?? '' })}
          </p>
        )}
      </div>

      <div className="mt-5 flex shrink-0 items-center justify-end gap-2">
        <Tooltip content={t('agentHistory.handoffDialog.closeLocked')} disabled={!locked} side="top" className="inline-flex">
          <button type="button" className="quiet-control rounded-full px-4 py-1.5 text-xs text-[color:var(--color-muted-foreground)] disabled:cursor-not-allowed disabled:opacity-50" disabled={locked} onClick={onClose}>
            {state === 'done' ? t('common.close') : t('common.cancel')}
          </button>
        </Tooltip>
        <button type="button" className="inline-flex items-center gap-1.5 rounded-full bg-[color:var(--color-primary)] px-4 py-1.5 text-xs text-white transition-opacity disabled:opacity-60" disabled={!activeTarget || state === 'working'} onClick={() => void submit()}>
          {state === 'working' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {state === 'working' ? t('agentHistory.handoffWorking') : state === 'done' ? t('agentHistory.handoffDialog.retry') : t('agentHistory.handoffDialog.submit')}
        </button>
      </div>
    </div>
  )
}
