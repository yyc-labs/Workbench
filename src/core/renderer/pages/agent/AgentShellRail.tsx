import { Bot, CircleStop } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { ShellPoolSlotSnapshot } from '../../../shared/shellPool'
import { AgentShellMirror } from '../../components/terminal-collection/AgentShellMirror'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { AgentStatusIndicator } from './AgentStatusIndicator'

const STATUS_ORDER: Record<ShellPoolSlotSnapshot['status'], number> = { busy: 0, starting: 1, idle: 2, dead: 3 }

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function statusDotClass(status: ShellPoolSlotSnapshot['status']): string {
  if (status === 'idle') return 'bg-[color:var(--color-success)]'
  return 'bg-[color:var(--color-muted-foreground)]'
}

/**
 * 聊天页右栏「Shell」：当前项目的常驻 Agent shell 池。
 * 上方列出 slot（状态 / 当前命令 / 忙碌时长），下方复用终端集合里同款只读镜像，
 * 用作命令卡住时的现场排查入口。
 */
export function AgentShellRail({ projectId }: { projectId: string }) {
  const { t } = useI18n()
  const slots = useAppStore((state) => state.shellPoolSlots)
  const stopAgentShellSlot = useAppStore((state) => state.stopAgentShellSlot)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const list = useMemo(
    () =>
      Object.values(slots)
        .filter((slot) => slot.projectId === projectId && slot.status !== 'dead')
        .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.slotId - b.slotId),
    [projectId, slots],
  )
  const selected = list.find((slot) => slot.slotKey === selectedKey) ?? list[0] ?? null
  const anyBusy = list.some((slot) => slot.status === 'busy')

  useEffect(() => {
    if (selectedKey && !list.some((slot) => slot.slotKey === selectedKey)) setSelectedKey(null)
  }, [list, selectedKey])

  useEffect(() => {
    if (!anyBusy) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [anyBusy])

  if (list.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
        <Bot className="h-5 w-5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.6} />
        <p className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.rail.shellEmpty')}</p>
        <p className="text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.rail.shellEmptyHint')}</p>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="max-h-[42%] shrink-0 overflow-y-auto">
        {list.map((slot) => {
          const active = slot.slotKey === selected?.slotKey
          const elapsed = slot.status === 'busy' ? formatElapsed(now - slot.lastUsedAt) : null
          return (
            <div key={slot.slotKey} className={`group/slot flex items-start gap-1 px-2.5 transition-colors ${active ? 'bg-[color:var(--color-accent)]' : 'hover:bg-[color:var(--color-accent)]/45'}`}>
              <button type="button" className="flex min-w-0 flex-1 flex-col gap-0.5 py-2 text-left text-[11px]" onClick={() => setSelectedKey(slot.slotKey)}>
                <span className="flex items-center gap-1.5">
                  {slot.status === 'busy' || slot.status === 'starting' ? <AgentStatusIndicator status="running" /> : <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass(slot.status)}`} />}
                  <span className="shrink-0 font-medium text-[color:var(--color-foreground)]">{t('terminalCollection.agentShell.title', { id: String(slot.slotId) })}</span>
                  <span className="shrink-0 rounded-full bg-[color:var(--color-accent)]/70 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{slot.shell}</span>
                  {elapsed ? <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-primary)]">{elapsed}</span> : null}
                </span>
                <span className="line-clamp-2 pl-3 font-mono leading-4 break-all text-[color:var(--color-muted-foreground)]">{slot.command ?? t('terminalCollection.agentShell.waiting')}</span>
              </button>
              <button
                type="button"
                title={t('localAgent.rail.shellStop')}
                aria-label={t('localAgent.rail.shellStop')}
                className="mt-1.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] opacity-0 transition-opacity hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-destructive)] group-hover/slot:opacity-100"
                onClick={() => {
                  void stopAgentShellSlot(slot.slotKey)
                }}
              >
                <CircleStop className="h-3 w-3" />
              </button>
            </div>
          )
        })}
      </div>
      {selected ? (
        <div className="min-h-0 flex-1 border-t border-[color:var(--color-border)]">
          <AgentShellMirror key={selected.slotKey} slotKey={selected.slotKey} fallbackStatus={selected.status} />
        </div>
      ) : null}
    </div>
  )
}
