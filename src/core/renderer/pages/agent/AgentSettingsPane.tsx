import { ArrowLeft } from 'lucide-react'
import { useI18n } from '../../i18n'
import { SettingsLocalAgentPanel } from '../settings/SettingsLocalAgentPanel'
import { AgentProjectCommandRulesPanel } from './AgentProjectCommandRulesPanel'

type AgentSettingsPaneProps = {
  onBack: () => void
  /** 当前项目：项目级命令免问规则只对本项目生效，必须按项目展示。 */
  projectId: string | null
}

/** 在 Agent 页主内容区直接展示设置面板，不弹窗、不跳转路由。 */
export function AgentSettingsPane({ onBack, projectId }: AgentSettingsPaneProps) {
  const { t } = useI18n()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
        <button type="button" className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.8} />
          {t('common.back')}
        </button>
        <span className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settingsLabel')}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto w-full max-w-[880px]">
          {projectId ? <AgentProjectCommandRulesPanel projectId={projectId} /> : null}
          <SettingsLocalAgentPanel />
        </div>
      </div>
    </div>
  )
}
