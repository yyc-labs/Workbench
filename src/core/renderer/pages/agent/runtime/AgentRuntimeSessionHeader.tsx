import { Check, Lock, Pencil, X } from 'lucide-react'
import { useState } from 'react'
import { deriveSessionBadges } from '../../../../shared/agentRuntime/runtimeUi'
import type { AgentThreadSnapshot } from '../../../../shared/agentRuntime/types'
import { useI18n } from '../../../i18n'
import { formatRuntimeTime } from '../../../lib/formatRuntimeTime'
import { RUNTIME_BADGE_CLASS, RUNTIME_BADGE_KEY, RUNTIME_SOURCE_KEY } from './agentRuntime.ui'

/**
 * 外部会话头部：身份信息与内联改名，版式与本机 Agent 的 AgentRunHeader 保持一致。
 * 归档走会话行右键菜单；模式/模型等会话控制放到输入框，和本机 Agent 的控件位置一致。
 */
export function AgentRuntimeSessionHeader({ snapshot, onRename }: { snapshot: AgentThreadSnapshot; onRename: (next: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string } }) {
  const { t, locale } = useI18n()
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)

  const session = snapshot.session
  // ACP / native 的会话标题都归宿主维护：Agent 未声明 set_title 时降级为本地改名。
  const canRename = session.capabilities.protocol === 'acp' || session.capabilities.actions.rename === true

  const commitRename = async () => {
    const next = draft.trim()
    if (!next || next === session.title) {
      setRenaming(false)
      return
    }
    setSaving(true)
    const result = await onRename(next)
    setSaving(false)
    if (result.ok) setRenaming(false)
  }

  return (
    <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-6 py-3">
      <div className="min-w-0 max-w-[760px] flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {renaming ? (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <input
                autoFocus
                value={draft}
                maxLength={80}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void commitRename()
                  if (event.key === 'Escape') setRenaming(false)
                }}
                placeholder={t('localAgent.rename.placeholder')}
                className="quiet-control h-7 min-w-0 flex-1 rounded-[8px] px-2 text-sm text-[color:var(--color-foreground)]"
              />
              <button
                type="button"
                onClick={() => void commitRename()}
                disabled={saving || !draft.trim()}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-success)] transition-colors hover:bg-[color:var(--color-accent)] disabled:opacity-40"
                title={t('common.save')}
                aria-label={t('common.save')}
              >
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
              <button type="button" onClick={() => setRenaming(false)} className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)]" title={t('common.cancel')} aria-label={t('common.cancel')}>
                <X className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            </div>
          ) : (
            <>
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-[color:var(--color-foreground)]" title={session.titleLocked ? t('localAgent.rename.lockedHint') : undefined}>
                {session.title}
              </h2>
              {session.titleLocked ? <Lock className="h-3 w-3 shrink-0 text-[color:var(--color-muted-foreground)]/60" strokeWidth={1.8} aria-label={t('localAgent.rename.lockedHint')} /> : null}
              <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t(RUNTIME_SOURCE_KEY[session.capabilities.protocol] ?? 'agentRuntime.sources.acp')}</span>
              {deriveSessionBadges(session).map((badge) => (
                <span key={badge.kind} className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${RUNTIME_BADGE_CLASS[badge.kind]}`}>
                  {t(RUNTIME_BADGE_KEY[badge.kind])}
                </span>
              ))}
              <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">{formatRuntimeTime(session.updatedAt, locale)}</span>
              {canRename ? (
                <button
                  type="button"
                  onClick={() => {
                    setDraft(session.title)
                    setRenaming(true)
                  }}
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  title={t('localAgent.rename.title')}
                  aria-label={t('localAgent.rename.title')}
                >
                  <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
