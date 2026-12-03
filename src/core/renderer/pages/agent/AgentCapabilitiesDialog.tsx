import { useMemo } from 'react'
import { LOCAL_AGENT_TOOL_DESCRIPTORS } from '../../../shared/localAgent/types'
import { ModalShell } from '../../components/ModalShell'
import { useI18n } from '../../i18n'

type AgentCapabilitiesDialogProps = {
  open: boolean
  onClose: () => void
}

const SOURCE_ORDER = ['builtin', 'app', 'external'] as const

export function AgentCapabilitiesDialog({ open, onClose }: AgentCapabilitiesDialogProps) {
  const { t } = useI18n()
  const availability = useMemo(() => {
    const counts = { builtin: { available: 0, total: 0 }, app: { available: 0, total: 0 }, external: { available: 0, total: 0 } }
    for (const tool of LOCAL_AGENT_TOOL_DESCRIPTORS) {
      const entry = counts[tool.source]
      entry.total += 1
      if (tool.available) entry.available += 1
    }
    return counts
  }, [])
  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[620px]" ariaLabel={t('localAgent.capabilities')}>
      <div className="flex max-h-[min(76vh,720px)] flex-col">
        <div className="border-b border-[color:var(--color-border)] px-5 py-4">
          <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.capabilities')}</h2>
          <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">
            {t('localAgent.capabilitiesHint', {
              builtinAvailable: String(availability.builtin.available),
              builtinTotal: String(availability.builtin.total),
              appAvailable: String(availability.app.available),
              appTotal: String(availability.app.total),
            })}
          </p>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {SOURCE_ORDER.map((source) => {
            const tools = LOCAL_AGENT_TOOL_DESCRIPTORS.filter((tool) => tool.source === source)
            if (tools.length === 0) return null
            return (
              <section key={source} className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t(`localAgent.toolSources.${source}`)}</h3>
                <div className="space-y-1.5">
                  {tools.map((tool) => (
                    <div key={tool.name} className={`flex items-start justify-between gap-3 rounded-[14px] border border-[color:var(--color-border)] px-3 py-2.5 ${tool.available ? 'bg-[color:var(--color-card)]' : 'bg-[color:var(--color-card)]/40 opacity-70'}`}>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t(`localAgent.tools.${tool.name}.title`)}</span>
                          <code className="rounded-full bg-[color:var(--color-accent)]/70 px-1.5 py-0.5 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{tool.name}</code>
                        </div>
                        <p className="mt-0.5 text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{t(`localAgent.tools.${tool.name}.description`)}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {tool.available && tool.parallelizable ? <span className="rounded-full bg-[color:var(--color-accent)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.parallelizable')}</span> : null}
                        {tool.available && tool.requiresVision ? <span className="rounded-full bg-[color:var(--color-accent)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.visionRequired')}</span> : null}
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${tool.available ? 'bg-[color:var(--color-success)]/15 text-[color:var(--color-success)]' : 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]'}`}>
                          {tool.available ? t('localAgent.available') : t('localAgent.reserved')}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      </div>
    </ModalShell>
  )
}
