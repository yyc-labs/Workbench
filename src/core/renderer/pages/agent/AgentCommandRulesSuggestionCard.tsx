import { ShieldCheck } from 'lucide-react'
import { useMemo, useState } from 'react'
import { isValidCommandRulePattern, type LocalAgentCommandRule, type LocalAgentCommandSuggestion, MAX_COMMAND_RULE_PATTERN_LENGTH } from '../../../shared/localAgent/commandRules'
import { Checkbox } from '../../components/ui/checkbox'
import { useI18n } from '../../i18n'

type AgentCommandRulesSuggestionCardProps = {
  items: LocalAgentCommandSuggestion[]
  /** 保存勾选的规则；由页面写入项目规则文件。 */
  onSave: (rules: LocalAgentCommandRule[]) => void | Promise<void>
  /** 跳过：只丢掉本次建议，不写任何文件。 */
  onDismiss: () => void
  /** 嵌在弹窗里时去掉自身卡片外壳（边框/背景/阴影/最大宽度），避免盒子套盒子。 */
  frameless?: boolean
}

type Row = {
  /** 建行时定下的稳定 id：pattern 可被用户改写，不能拿来当 key。 */
  id: string
  command: string
  pattern: string
  enabled: boolean
}

/**
 * 会话结束后的「以后不再询问」建议卡：
 * 危险命令当时只能一条条批，跑完这一轮再把「要不要记成规则」交给用户。
 * 入口是左下角那条 toast 的「查看」，本卡片嵌在 `AgentCommandRulesDialog` 里（`frameless`）；
 * 正则默认钉住目标参数，可逐条改写或取消。
 */
export function AgentCommandRulesSuggestionCard({ items, onSave, onDismiss, frameless = false }: AgentCommandRulesSuggestionCardProps) {
  const { t } = useI18n()
  const [rows, setRows] = useState<Row[]>(() => items.map((item, index) => ({ id: `suggestion-${index}`, command: item.command, pattern: item.pattern, enabled: true })))
  const [saving, setSaving] = useState(false)

  const invalid = useMemo(() => rows.some((row) => row.enabled && !isValidCommandRulePattern(row.pattern)), [rows])
  const enabledCount = rows.filter((row) => row.enabled && isValidCommandRulePattern(row.pattern)).length

  if (items.length === 0 || rows.length === 0) return null

  const save = async () => {
    if (invalid || enabledCount === 0 || saving) return
    setSaving(true)
    try {
      const now = Date.now()
      await onSave(rows.filter((row) => row.enabled && isValidCommandRulePattern(row.pattern)).map((row) => ({ pattern: row.pattern.trim(), level: 'dangerous' as const, sample: row.command, createdAt: now })))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={frameless ? 'flex w-full flex-col' : 'mx-auto mt-3 w-full max-w-[780px] overflow-hidden rounded-[20px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)] backdrop-blur-[14px]'}>
      <div className={frameless ? 'flex flex-col gap-2.5' : 'flex flex-col gap-2.5 px-4 py-3'}>
        <div className="flex min-w-0 items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.8} />
          <span className="shrink-0 text-xs font-semibold text-[color:var(--color-foreground)]">{t('localAgent.commandRules.suggestionTitle')}</span>
          <span className="ml-auto shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.commandRules.suggestionScope')}</span>
        </div>
        <p className="text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.commandRules.suggestionDescription')}</p>
        <div className="flex flex-col gap-2">
          {rows.map((row, index) => {
            const rowInvalid = row.enabled && !isValidCommandRulePattern(row.pattern)
            return (
              <div key={row.id} className="rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/30 px-3 py-2">
                <div className="flex min-w-0 items-start gap-2">
                  <Checkbox className="mt-1 h-3.5 w-3.5 shrink-0 accent-[color:var(--color-primary)]" checked={row.enabled} onChange={(event) => setRows((current) => current.map((item, itemIndex) => (itemIndex === index ? { ...item, enabled: event.target.checked } : item)))} />
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <code className="min-w-0 truncate font-mono text-[11px] leading-5 text-[color:var(--color-foreground)]" title={row.command}>
                      {row.command}
                    </code>
                    <input
                      className="h-7 w-full rounded-[8px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)] px-2 font-mono text-[11px] text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
                      value={row.pattern}
                      spellCheck={false}
                      maxLength={MAX_COMMAND_RULE_PATTERN_LENGTH}
                      placeholder={t('localAgent.commandRules.patternPlaceholder')}
                      disabled={!row.enabled}
                      onChange={(event) => setRows((current) => current.map((item, itemIndex) => (itemIndex === index ? { ...item, pattern: event.target.value } : item)))}
                    />
                    {rowInvalid ? <span className="text-[10px] leading-4 text-[color:var(--color-destructive)]">{t('localAgent.commandRules.patternInvalid')}</span> : null}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <p className="min-w-0 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.commandRules.suggestionSafety')}</p>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button type="button" className="inline-flex h-7 items-center rounded-full border border-[color:var(--color-border)] px-3 text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" onClick={onDismiss} disabled={saving}>
              {t('localAgent.commandRules.suggestionSkip')}
            </button>
            <button type="button" className="inline-flex h-7 items-center rounded-full bg-primary px-3 text-[11px] font-medium text-white transition-colors hover:bg-primary-hover disabled:opacity-50" onClick={() => void save()} disabled={invalid || enabledCount === 0 || saving}>
              {t('localAgent.commandRules.suggestionSave', { count: enabledCount })}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
