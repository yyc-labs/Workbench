import { ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'

type AgentProjectCommandRulesPanelProps = {
  projectId: string
}

/**
 * 本项目命令免问规则：来源是 `<project>/.yworkbench/local-agent/command-rules.json`。
 * 只做查看与删除——新增走审批卡的「本项目以后不再询问」或会话结束后的建议卡，
 * 避免这里变成一个需要手写正则的编辑器。规则不进全局设置：换项目就换一套。
 */
export function AgentProjectCommandRulesPanel({ projectId }: AgentProjectCommandRulesPanelProps) {
  const { t } = useI18n()
  const rules = useAppStore((state) => state.localAgentCommandRules)
  const rulesProjectId = useAppStore((state) => state.localAgentCommandRulesProjectId)
  const file = useAppStore((state) => state.localAgentCommandRulesFile)
  const loadRules = useAppStore((state) => state.loadLocalAgentCommandRules)
  const removeRule = useAppStore((state) => state.removeLocalAgentCommandRule)
  const [removing, setRemoving] = useState<string | null>(null)

  useEffect(() => {
    void loadRules(projectId).catch(() => undefined)
  }, [loadRules, projectId])

  const visible = rulesProjectId === projectId ? rules : []

  const handleRemove = async (pattern: string) => {
    if (removing) return
    setRemoving(pattern)
    try {
      await removeRule(projectId, pattern)
    } finally {
      setRemoving(null)
    }
  }

  return (
    <section className="surface-card mb-4 px-5 py-4">
      <div className="flex min-w-0 items-center gap-2">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.8} />
        <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.commandRules.title')}</h3>
        <span className="ml-auto shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.commandRules.count', { count: visible.length })}</span>
      </div>
      <p className="mt-1.5 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.commandRules.description')}</p>
      {file ? <p className="mt-1 font-mono text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{file}</p> : null}
      {visible.length === 0 ? (
        <p className="mt-3 rounded-[12px] border border-dashed border-[color:var(--color-border)] px-3 py-4 text-center text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.commandRules.empty')}</p>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          {visible.map((rule) => (
            <div key={rule.pattern} className="rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/30 px-3 py-2">
              <div className="flex min-w-0 items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <code className="min-w-0 break-all font-mono text-[11px] leading-5 text-[color:var(--color-foreground)]">{rule.pattern}</code>
                  {rule.sample ? (
                    <span className="min-w-0 truncate font-mono text-[10px] leading-4 text-[color:var(--color-muted-foreground)]" title={rule.sample}>
                      {rule.sample}
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-[color:var(--color-border)] px-2 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:border-[color:var(--color-destructive)]/50 hover:text-[color:var(--color-destructive)] disabled:opacity-50"
                  onClick={() => void handleRemove(rule.pattern)}
                  disabled={removing === rule.pattern}
                  title={t('localAgent.commandRules.remove')}
                >
                  <Trash2 className="h-3 w-3" strokeWidth={1.8} />
                  {t('localAgent.commandRules.remove')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
