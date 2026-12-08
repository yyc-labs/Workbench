import { Globe, Highlighter, X } from 'lucide-react'
import type { LocalAgentContextNote } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'

type AgentContextNoteChipProps = {
  note: LocalAgentContextNote
  /** 传入时：浏览器标签 chip 整块可点，把对应页面切回右栏浏览器。 */
  onOpen?: (note: LocalAgentContextNote) => void
  /** 传入时：右侧保留移除按钮（只在输入框草稿里需要，已发送的消息只回看）。 */
  onRemove?: (id: string) => void
}

/**
 * 浏览器上下文 chip（标签页 / 网页标注）：输入框草稿与已发送用户消息共用同一套外观，
 * 避免「发出去之后引用就看不见了」的两套实现走样。
 */
export function AgentContextNoteChip({ note, onOpen, onRemove }: AgentContextNoteChipProps) {
  const { t } = useI18n()
  // 网页标注没有可回跳的目标：只有浏览器标签整块可点。
  const actionable = Boolean(onOpen) && note.kind === 'browser-tab'
  const icon = note.kind === 'browser-annotation' ? <Highlighter className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.9} /> : <Globe className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={1.9} />
  return (
    <div className={`agent-context-chip group relative${actionable ? ' is-actionable' : ''}`} title={note.text}>
      {actionable ? (
        <button type="button" className="agent-context-chip-open" onClick={() => onOpen?.(note)} title={t('localAgent.openContextNote')} aria-label={`${t('localAgent.openContextNote')}: ${note.title}`}>
          {icon}
          <span className="agent-context-chip-label">{note.title}</span>
        </button>
      ) : (
        <>
          {icon}
          <span className="agent-context-chip-label">{note.title}</span>
        </>
      )}
      {onRemove ? (
        <button type="button" className="agent-context-chip-remove" onClick={() => onRemove(note.id)} title={t('localAgent.removeContextNote')} aria-label={t('localAgent.removeContextNote')}>
          <X className="h-2.5 w-2.5" strokeWidth={2.4} />
        </button>
      ) : null}
    </div>
  )
}
