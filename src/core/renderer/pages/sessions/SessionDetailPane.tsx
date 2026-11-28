import { ArrowLeft, ArrowLeftRight, Check, Copy, Cpu, FolderOpen, GitBranch, Play, SendHorizontal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { extractAgentDispatchMarkerId } from '../../../shared/agentHistory/dispatchMarker'
import type { AgentHistorySessionView } from '../../../shared/types/agentHistory'
import type { AgentHistoryHandoffRecord } from '../../../shared/types/agentHistoryHandoff'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import type { AgentHistoryRenderingConfig } from '../../../shared/types/agentHistoryRendering'
import { useI18n } from '../../i18n'
import { Tooltip } from '../../components/ui/tooltip'
import { HandoffDialog } from './HandoffDialog'
import { HandoffPackageDrawer, type HandoffPackageDrawerTarget } from './HandoffPackageDrawer'
import { SessionPreviewList } from './SessionPreviewList'
import { sessionAgentIcon } from './sessionAgentMeta'

interface SessionDetailPaneProps {
  projectId: string
  projectPath: string
  renderingConfig: AgentHistoryRenderingConfig
  session: AgentHistorySessionView
  providers: AgentHistoryProviderInfo[]
  onBack: () => void
  onHandoffCreated: () => void
}

type ResumeState = 'idle' | 'starting' | 'started' | 'failed'

export function SessionDetailPane({ projectId, projectPath, renderingConfig, session, providers, onBack, onHandoffCreated }: SessionDetailPaneProps) {
  const { t, formatDateTime } = useI18n()
  const navigate = useNavigate()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [resumeState, setResumeState] = useState<ResumeState>('idle')
  const [resumeReason, setResumeReason] = useState<string | null>(null)
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [packageTarget, setPackageTarget] = useState<HandoffPackageDrawerTarget | null>(null)
  const [handoffRecords, setHandoffRecords] = useState<AgentHistoryHandoffRecord[]>([])
  const [messages, setMessages] = useState<AgentHistorySessionView['previewMessages']>([])
  const [messageCursor, setMessageCursor] = useState(session.messageCount)
  const [messagesLoading, setMessagesLoading] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const preserveScrollRef = useRef<{ height: number; top: number } | null>(null)

  const loadOlderMessages = useCallback(
    async (initial = false) => {
      if (messagesLoading || (messageCursor === 0 && !initial)) return
      setMessagesLoading(true)
      try {
        const before = initial ? session.messageCount : messageCursor
        const page = await window.electronAPI.readAgentHistoryMessages({ projectId, sessionKey: session.sessionKey, agent: session.agent, before, limit: 30 })
        if (!initial && scrollRef.current) preserveScrollRef.current = { height: scrollRef.current.scrollHeight, top: scrollRef.current.scrollTop }
        setMessages((current) => (initial ? page.messages : [...page.messages, ...current]))
        setMessageCursor(page.nextBefore ?? 0)
        if (initial)
          requestAnimationFrame(() => {
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
          })
      } catch {
        // Providers without full-transcript reading (or a failed page read)
        // fall back to the preview messages carried by the session row.
        if (initial) {
          setMessages(session.previewMessages)
          setMessageCursor(0)
        }
      } finally {
        setMessagesLoading(false)
      }
    },
    [messageCursor, messagesLoading, projectId, session.agent, session.messageCount, session.previewMessages, session.sessionKey],
  )

  useEffect(() => {
    void loadOlderMessages(true)
    return () => {
      setMessages([])
      setMessageCursor(0)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.sessionKey])

  // 转交来的会话：首条消息行首带 [#hnd-*] 锚点，记录列表把来源智能体与包文件对上。
  useEffect(() => {
    let cancelled = false
    void window.electronAPI
      .listAgentHistoryHandoffs()
      .then((records) => {
        if (!cancelled) setHandoffRecords(records)
      })
      .catch(() => {
        if (!cancelled) setHandoffRecords([])
      })
    return () => {
      cancelled = true
    }
  }, [projectId])

  useEffect(() => {
    const preserved = preserveScrollRef.current
    if (!preserved || !scrollRef.current) return
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight - preserved.height + preserved.top
    preserveScrollRef.current = null
  }, [messages])

  // Capability-driven resume — the button starts the CLI via the AI Runtime
  // chain; fork semantics (claude) mean the continued conversation appears as
  // a NEW session (notice below).
  const handleResume = async () => {
    if (resumeState === 'starting') return
    setResumeState('starting')
    setResumeReason(null)
    try {
      const result = await window.electronAPI.resumeAgentHistory({ projectId, sessionKey: session.sessionKey })
      if (result.ok) {
        setResumeState('started')
      } else {
        setResumeState('failed')
        setResumeReason(result.reason)
      }
    } catch {
      setResumeState('failed')
      setResumeReason('LAUNCH_FAILED')
    }
    setTimeout(() => {
      setResumeState('idle')
      setResumeReason(null)
    }, 5000)
  }

  const resolveSessionPath = async (sessionKey: string) => {
    try {
      const result = await window.electronAPI.resolveAgentHistorySessionPath({ projectId, sessionKey })
      return result.ok ? result.filePath : null
    } catch {
      return null
    }
  }

  const handleCopyPath = async () => {
    const filePath = await resolveSessionPath(session.sessionKey)
    if (!filePath) {
      setCopyState('failed')
      setTimeout(() => setCopyState('idle'), 1500)
      return
    }
    try {
      await navigator.clipboard.writeText(filePath)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
    setTimeout(() => setCopyState('idle'), 1500)
  }

  const handleOpenFolder = async () => {
    const filePath = await resolveSessionPath(session.sessionKey)
    if (!filePath) return
    try {
      await window.electronAPI.openFolder(filePath, filePath)
    } catch {
      // best effort only
    }
  }

  const title = session.title ?? session.sessionId ?? t('agentHistory.untitled')
  const AgentIcon = sessionAgentIcon(session.agent, providers)
  const handoffDispatchId = extractAgentDispatchMarkerId(session.title, session.previewMessages.find((message) => message.role === 'user')?.text)
  const handoffSource = handoffDispatchId ? (handoffRecords.find((record) => record.id === handoffDispatchId) ?? null) : null
  // 正文里的包路径本身就带记录 id，所以 chip 不依赖锚点是否被截进标题；记录查不到时只少一个来源名。
  const openHandoffPackage = (dispatchId: string) => setPackageTarget({ dispatchId, sourceAgent: handoffRecords.find((record) => record.id === dispatchId)?.sourceAgent })
  // 来源会话就在当前这条上时不给出口（点了等于原地跳）；跨项目沿用转交记录卡的直跳链路，不需认锚点。
  const packageSourceRecord = packageTarget ? (handoffRecords.find((record) => record.id === packageTarget.dispatchId) ?? null) : null
  const openPackageSource =
    packageSourceRecord && !(packageSourceRecord.sourceProjectId === projectId && packageSourceRecord.sourceSessionKey === session.sessionKey) ? () => navigate(`/project/${packageSourceRecord.sourceProjectId}/sessions`, { state: { focusSessionKey: packageSourceRecord.sourceSessionKey } }) : undefined
  const canResume = Boolean(session.sessionId)
  const resumeLabel = resumeState === 'starting' ? t('agentHistory.resumeStarting') : resumeState === 'started' ? t('agentHistory.resumeStarted') : resumeState === 'failed' ? (resumeReason ? t(`agentHistory.resumeReasons.${resumeReason}` as never) : t('agentHistory.resumeFailed')) : t('agentHistory.resume')
  const previewMessages = messages.map((message, index) => {
    if (index !== 0 || message.role !== 'user') return message
    const heading = message.text.match(/^\s{0,3}#{1,6}\s+(.+?)(?:\r?\n|$)/)
    if (!heading) return message
    const normalize = (value: string) =>
      value
        .replace(/^\s{0,3}#{1,6}\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase()
    const normalizedTitle = normalize(title)
    const normalizedHeading = normalize(heading[1])
    const isDuplicateHeading = normalizedTitle === normalizedHeading || (session.agent === 'codex' && normalizedTitle.startsWith(normalizedHeading))
    if (!isDuplicateHeading) return message
    const text = message.text.slice(heading[0].length).replace(/^\s+/, '')
    return text ? { ...message, text } : message
  })

  return (
    <>
      <header className="shrink-0 border-b border-[color:var(--color-border)]/70 bg-[color:var(--color-card)]/80 px-5 py-4 backdrop-blur-xl">
        <div className="flex items-start gap-3">
          <button type="button" aria-label={t('common.back')} className="quiet-control mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)] lg:hidden" onClick={onBack}>
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
          <div className="min-w-0 flex-1">
            <h3 className="line-clamp-2 text-[15px] font-medium leading-snug text-[color:var(--color-foreground)]" title={title}>
              {title}
            </h3>
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">
              {handoffSource && (
                <Tooltip content={t('agentHistory.openPackageTip')}>
                  <button type="button" onClick={() => openHandoffPackage(handoffSource.id)} className="inline-flex max-w-[220px] items-center gap-1 rounded-full bg-[color:var(--color-accent)] px-2 py-0.5 font-medium text-[color:var(--color-primary)] transition-colors hover:bg-[color:var(--color-accent)]/70">
                    <ArrowLeftRight className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                    <span className="truncate">{t('agentHistory.handoffFrom', { agent: handoffSource.sourceAgent })}</span>
                  </button>
                </Tooltip>
              )}
              <span className="inline-flex items-center gap-1 font-medium">
                <AgentIcon className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                {session.agent}
              </span>
              <span className="rounded-full bg-[color:var(--color-accent)] px-2 py-0.5">{formatDateTime(session.updatedAt)}</span>
              <span className="rounded-full bg-[color:var(--color-accent)] px-2 py-0.5">{t('agentHistory.messageCount', { count: session.messageCount })}</span>
              {session.model && (
                <span className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-full bg-[color:var(--color-accent)] px-2 py-0.5">
                  <Cpu className="h-3 w-3 shrink-0" />
                  {session.model}
                </span>
              )}
              {session.branch && (
                <span className="inline-flex max-w-[140px] items-center gap-1 truncate rounded-full bg-[color:var(--color-accent)] px-2 py-0.5">
                  <GitBranch className="h-3 w-3 shrink-0" />
                  {session.branch}
                </span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Tooltip content={!canResume ? t('agentHistory.resumeReasons.NO_SESSION_ID') : t('agentHistory.resumeForkNotice')}>
              <button type="button" onClick={() => void handleResume()} disabled={!canResume || resumeState === 'starting'} className="inline-flex items-center gap-1.5 rounded-full bg-[color:var(--color-primary)] px-3.5 py-1.5 text-xs text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-45">
                <Play className="h-3.5 w-3.5 shrink-0" />
                {resumeLabel}
              </button>
            </Tooltip>
            <button type="button" onClick={() => setHandoffOpen(true)} className="quiet-control inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]">
              <SendHorizontal className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
              {t('agentHistory.handoff')}
            </button>
            <Tooltip content={copyState === 'copied' ? t('agentHistory.copied') : copyState === 'failed' ? t('agentHistory.copyFailed') : t('agentHistory.copyPath')}>
              <button
                type="button"
                className="quiet-control inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
                onClick={() => {
                  void handleCopyPath()
                }}
              >
                {copyState === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </Tooltip>
            <Tooltip content={t('agentHistory.openFolder')}>
              <button
                type="button"
                className="quiet-control inline-flex h-8 w-8 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
                onClick={() => {
                  void handleOpenFolder()
                }}
              >
                <FolderOpen className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </div>
        </div>
        {resumeState === 'started' && <p className="mt-2.5 rounded-[12px] bg-[color:var(--color-accent)]/70 px-3 py-1.5 text-[11px] text-[color:var(--color-foreground)]">{t('agentHistory.resumeForkNotice')}</p>}
      </header>
      <div
        ref={scrollRef}
        onScroll={(event) => {
          if (event.currentTarget.scrollTop < 100 && messageCursor > 0 && !messagesLoading) void loadOlderMessages()
        }}
        className="min-h-0 flex-1 overflow-y-auto bg-[color:var(--color-background)]/35 px-5 py-5"
      >
        {messagesLoading && <p className="mb-3 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.loadingMore')}</p>}
        <SessionPreviewList messages={previewMessages} projectPath={projectPath} renderingConfig={renderingConfig} onOpenHandoffPackage={openHandoffPackage} />
      </div>

      <HandoffPackageDrawer target={packageTarget} projectPath={projectPath} onOpenSourceSession={openPackageSource} onClose={() => setPackageTarget(null)} />

      {handoffOpen && (
        <HandoffDialog
          open
          onClose={() => setHandoffOpen(false)}
          sourceAgent={session.agent}
          sourceSessionKey={session.sessionKey}
          projectId={projectId}
          targetOptions={providers.filter((provider) => !provider.invalidReason).map((provider) => ({ id: provider.id, name: provider.name, autoApproveSupported: provider.autoApproveSupported }))}
          onCreated={() => onHandoffCreated()}
        />
      )}
    </>
  )
}
