import { Loader2, Lock } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { ShellPoolTranscriptEntry } from '../../../shared/shellPool'
import { useI18n } from '../../i18n'
import type { InterpolationValues, MessageKey } from '../../i18n/messages'
import { useAppStore } from '../../stores/appStore'

type Translate = (key: MessageKey, values?: InterpolationValues) => string

function doneLabel(entry: Extract<ShellPoolTranscriptEntry, { kind: 'done' }>, t: Translate): string {
  const seconds = (entry.durationMs / 1000).toFixed(1)
  if (entry.cancelled) return t('terminalCollection.agentShell.cancelled', { seconds })
  if (entry.timedOut) return t('terminalCollection.agentShell.timedOut', { seconds })
  if (entry.exitCode === null) return t('terminalCollection.agentShell.completedUnknownCode', { seconds })
  return t('terminalCollection.agentShell.completed', { code: String(entry.exitCode), seconds })
}

/**
 * Read-only mirror of one pool slot: command echoes and streamed output are
 * written by the main process, never typed by the user (no write channel).
 */
export function AgentShellMirror({ slotKey, fallbackStatus }: { slotKey: string; fallbackStatus: string }) {
  const { t } = useI18n()
  const slot = useAppStore((state) => state.shellPoolSlots[slotKey])
  const entries = useAppStore((state) => state.shellPoolTranscripts[slotKey])
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const stickToBottomRef = useRef(true)

  useEffect(() => {
    const element = scrollRef.current
    if (!element || !stickToBottomRef.current) return
    element.scrollTop = element.scrollHeight
  }, [entries])

  const status = slot?.status ?? fallbackStatus
  const statusLabel = status === 'busy' ? t('terminalCollection.agentShell.busy') : status === 'starting' ? t('terminalCollection.agentShell.starting') : t('terminalCollection.agentShell.idle')
  const busy = status === 'busy' || status === 'starting'

  return (
    <div className="flex h-full flex-col bg-[color:var(--color-background-sunken)]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--color-border)] px-3 py-1.5 text-[11px]">
        <span className="font-mono font-medium tracking-wide text-[color:var(--color-foreground)]">{t('terminalCollection.agentShell.title', { id: String(slot?.slotId ?? '?') })}</span>
        <span className="flex items-center gap-2 text-[color:var(--color-muted-foreground)]">
          <span className="inline-flex items-center gap-1">
            <Lock className="h-3 w-3" />
            {t('terminalCollection.agentShell.readOnly')}
          </span>
          <span className="inline-flex items-center gap-1">
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <span className={`h-1.5 w-1.5 rounded-full ${status === 'idle' ? 'bg-[color:var(--color-success)]' : 'bg-[color:var(--color-warning)]'}`} />}
            {statusLabel}
          </span>
        </span>
      </div>
      <div
        ref={scrollRef}
        onScroll={() => {
          const element = scrollRef.current
          if (!element) return
          stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
        }}
        className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-5 whitespace-pre-wrap text-[color:var(--color-foreground)]"
      >
        {entries && entries.length > 0 ? (
          entries.map((entry, index) => {
            const key = `${entry.kind}-${entry.at}-${index}`
            if (entry.kind === 'command') {
              const prompt = slot?.shell?.startsWith('wsl:') ? '$' : 'PS'
              return (
                <div key={key}>
                  <span className="text-[color:var(--color-primary)]">
                    {prompt} {entry.cwd}&gt;
                  </span>{' '}
                  {entry.command}
                </div>
              )
            }
            if (entry.kind === 'output') {
              return (
                <div key={key} className={entry.stream === 'stderr' ? 'text-[color:var(--color-warning)]' : undefined}>
                  {entry.text}
                </div>
              )
            }
            return (
              <div key={key} className="mt-1 text-[color:var(--color-muted-foreground)]">
                {doneLabel(entry, t)}
              </div>
            )
          })
        ) : (
          <p className="text-[color:var(--color-muted-foreground)]">{t('terminalCollection.agentShell.waiting')}</p>
        )}
      </div>
    </div>
  )
}
