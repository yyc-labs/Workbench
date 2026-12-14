import { useState } from 'react'
import { deriveSessionBadges } from '../../../../shared/agentRuntime/runtimeUi'
import type { AgentThreadSnapshot } from '../../../../shared/agentRuntime/types'
import { Button } from '../../../components/ui/button'
import { ModalShell } from '../../../components/ModalShell'
import { useI18n } from '../../../i18n'
import { useAppStore } from '../../../stores/appStore'
import { RUNTIME_BADGE_CLASS, RUNTIME_BADGE_KEY, RUNTIME_SOURCE_KEY, formatRuntimeTime } from './agentRuntime.ui'

/**
 * 外部会话头部：只保留身份信息与改名。
 * 归档走会话行右键菜单；模式/模型等会话控制放到输入框，和本机 Agent 的控件位置一致。
 */
export function AgentRuntimeSessionHeader({ snapshot }: { snapshot: AgentThreadSnapshot }) {
  const { t, locale } = useI18n()
  const renameSession = useAppStore((s) => s.renameAgentRuntimeSession)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState('')

  const session = snapshot.session
  const canRename = session.capabilities.actions.rename === true

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[color:var(--color-border)] px-5 py-3">
        <h2 className="min-w-0 truncate text-sm font-semibold text-[color:var(--color-foreground)]">{session.title}</h2>
        <span className="rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t(RUNTIME_SOURCE_KEY[session.capabilities.protocol] ?? 'agentRuntime.sources.acp')}</span>
        {deriveSessionBadges(session).map((badge) => (
          <span key={badge.kind} className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${RUNTIME_BADGE_CLASS[badge.kind]}`}>
            {t(RUNTIME_BADGE_KEY[badge.kind])}
          </span>
        ))}
        <span className="text-[10px] text-[color:var(--color-muted-foreground)]">{formatRuntimeTime(session.updatedAt, locale)}</span>
        {canRename ? (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setRenameDraft(session.title)
                setRenameOpen(true)
              }}
            >
              {t('agentRuntime.detail.rename')}
            </Button>
          </div>
        ) : null}
      </div>

      <ModalShell open={renameOpen} onClose={() => setRenameOpen(false)} widthClassName="max-w-[440px]" ariaLabel={t('agentRuntime.detail.rename')}>
        <div className="flex flex-col gap-3 p-5">
          <div className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('agentRuntime.detail.rename')}</div>
          <input className="quiet-control h-9 rounded-xl px-3 text-sm text-[color:var(--color-foreground)] outline-none" placeholder={t('agentRuntime.detail.renamePlaceholder')} value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} />
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setRenameOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                const next = renameDraft.trim()
                if (next) void renameSession(session.ref, next)
                setRenameOpen(false)
              }}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </ModalShell>
    </>
  )
}
