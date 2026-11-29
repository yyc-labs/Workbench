import { ArrowLeftRight, Check, Copy, ExternalLink, FileText, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { buildAgentHandoffLoadPrompt } from '../../../shared/agentHistory/dispatchMarker'
import type { AgentHistoryHandoffRecord } from '../../../shared/types/agentHistoryHandoff'
import { toast } from '../../components/ui/toast'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from '../code/code.clipboard'

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-[color:var(--color-muted)]/60 text-[color:var(--color-muted-foreground)]',
  delivered: 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]',
  loaded: 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]',
  confirmed: 'bg-primary/12 text-[color:var(--color-primary)]',
  failed: 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)]',
}

interface HandoffRecordsCardProps {
  projectId: string
}

/** 转交记录浮层：delivered ≠ loaded ≠ confirmed，manual 机制的记录需人工确认加载。 */
export function HandoffRecordsCard({ projectId }: HandoffRecordsCardProps) {
  const { t, formatDateTime } = useI18n()
  const navigate = useNavigate()
  const [records, setRecords] = useState<AgentHistoryHandoffRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [targetMissId, setTargetMissId] = useState<string | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    try {
      const all = await window.electronAPI.listAgentHistoryHandoffs()
      setRecords(all.filter((record) => record.sourceProjectId === projectId || record.targetProjectId === projectId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    } catch {
      setRecords([])
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void reload()
  }, [reload])

  const confirm = async (id: string) => {
    setBusyId(id)
    try {
      const updated = await window.electronAPI.confirmAgentHistoryHandoff({ id, loaded: true })
      if (updated) setRecords((current) => current.map((record) => (record.id === id ? updated : record)))
    } finally {
      setBusyId(null)
    }
  }

  const openSourceSession = (record: AgentHistoryHandoffRecord) => {
    navigate(`/project/${record.sourceProjectId}/sessions`, { state: { focusSessionKey: record.sourceSessionKey } })
  }

  // 目标侧只记录了「启动过」，会话 id 要现扫现认；认不出就原地说明，不把人丢到列表页自己找。
  const openTargetSession = async (record: AgentHistoryHandoffRecord) => {
    setBusyId(record.id)
    setTargetMissId(null)
    try {
      const match = await window.electronAPI.matchAgentHistoryDispatch({ projectId: record.targetProjectId, dispatchId: record.id })
      if (!match.ok) {
        setTargetMissId(record.id)
        return
      }
      navigate(`/project/${record.targetProjectId}/sessions`, { state: { focusSessionKey: match.sessionKey } })
    } catch {
      setTargetMissId(record.id)
    } finally {
      setBusyId(null)
    }
  }

  // 桌面端目标收不到终端拉起：把加载提示复制出来，用户粘贴进目标会话即可（锚点保留，事后仍能被派发匹配认出）。
  // 旧记录没存 loadPrompt 文本，措辞同源重建（锚点+路径等价，历史一样能复制）。
  const copyLoadPrompt = async (record: AgentHistoryHandoffRecord) => {
    const text = record.loadPrompt ?? buildAgentHandoffLoadPrompt(record)
    const copied = await copyTextToClipboard(text)
    if (copied) toast.success(t('agentHistory.handoffRecords.loadPromptCopied'))
    else toast.error(t('agentHistory.handoffRecords.loadPromptCopyFailed'))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[color:var(--color-border)]/60 px-4 py-2.5">
        <p className="text-[13px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.handoffRecords.title')}</p>
        <button type="button" className="quiet-control inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)]" onClick={() => void reload()} title={t('agentHistory.refresh')}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {records.length === 0 && !loading && <p className="px-3 py-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffRecords.empty')}</p>}
        <ul className="flex flex-col gap-1">
          {records.map((record) => (
            <li key={record.id} className="rounded-[13px] px-3 py-2.5 transition-colors hover:bg-[color:var(--color-accent)]/50">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-[color:var(--color-foreground)]" title={record.sourceTitle ?? record.sourceSessionKey}>
                  {record.sourceTitle ?? record.sourceSessionKey}
                </span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10.5px] ${STATUS_STYLE[record.status] ?? STATUS_STYLE.pending}`}>{record.status === 'delivered' || record.status === 'loaded' ? t('agentHistory.handoffRecords.awaiting') : t(`agentHistory.handoffRecords.status.${record.status}` as never)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[color:var(--color-muted-foreground)]">
                <span className="inline-flex items-center gap-1">
                  <ArrowLeftRight className="h-3 w-3" strokeWidth={1.8} />
                  {record.sourceAgent} → {record.targetAgent}
                </span>
                <span>{t(`agentHistory.handoffRecords.mode.${record.mode}` as never)}</span>
                <span>{t(`agentHistory.handoffRecords.mechanism.${record.mechanism}` as never)}</span>
                {record.autoApprove && <span className="text-[color:var(--color-primary)]">{t('agentHistory.handoffRecords.autoApprove')}</span>}
                <span>{formatDateTime(record.createdAt)}</span>
                {record.note && (
                  <span className="w-full truncate text-[color:var(--color-muted-foreground)]/80" title={record.note}>
                    {record.note}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex items-center gap-1">
                {(record.status === 'delivered' || record.status === 'loaded') && (
                  <button type="button" className="quiet-control inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[color:var(--color-foreground)]" disabled={busyId === record.id} onClick={() => void confirm(record.id)}>
                    <Check className="h-3 w-3" />
                    {t('agentHistory.handoffRecords.confirm')}
                  </button>
                )}
                <Tooltip content={t('agentHistory.handoffRecords.openSource')}>
                  <button type="button" className="quiet-control inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => openSourceSession(record)}>
                    <FileText className="h-3.5 w-3.5" />
                  </button>
                </Tooltip>
                {(record.loadPrompt || record.packagePath) && (
                  <Tooltip content={t('agentHistory.handoffRecords.copyLoadPrompt')}>
                    <button type="button" className="quiet-control inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => void copyLoadPrompt(record)}>
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                )}
                {record.mechanism !== 'manual' && (
                  <Tooltip content={t('agentHistory.handoffRecords.openTarget')}>
                    <button
                      type="button"
                      className={`quiet-control inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors ${targetMissId === record.id ? 'text-[color:var(--color-warning)]' : 'text-[color:var(--color-primary)]'}`}
                      disabled={busyId === record.id}
                      onClick={() => void openTargetSession(record)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                )}
                {targetMissId === record.id && <span className="truncate text-[11px] text-[color:var(--color-muted-foreground)]/80">{t('agentHistory.handoffRecords.targetSessionMiss')}</span>}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
