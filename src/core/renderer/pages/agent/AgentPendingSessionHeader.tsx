import { useI18n } from '../../i18n'
import { AgentStatusPill } from './AgentStatusPill'
import { RUNTIME_SOURCE_KEY } from './runtime/agentRuntime.ui'

type AgentPendingSessionHeaderProps = {
  /** 占位标题：取首条用户消息，没有正文时回落到「新对话」。 */
  title: string
  /** 目标 Agent 协议：决定是否显示来源徽标，与落定后的真实头部保持同一版式。 */
  protocol: 'native' | 'acp'
}

/**
 * 新会话首轮在真正建好会话/落盘之前的占位头部。
 * 发消息后先撑起头部区域，避免只剩一条用户气泡、上方空一块；会话落定后由真实头部接管。
 */
export function AgentPendingSessionHeader({ title, protocol }: AgentPendingSessionHeaderProps) {
  const { t } = useI18n()
  return (
    <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
      <div className="flex min-w-0 max-w-[760px] flex-1 items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[color:var(--color-foreground)]" title={title}>
          {title}
        </h2>
        {protocol === 'acp' ? <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t(RUNTIME_SOURCE_KEY.acp)}</span> : null}
        <AgentStatusPill status="queued" className="shrink-0 whitespace-nowrap" />
      </div>
    </div>
  )
}
