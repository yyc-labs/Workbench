import { BotMessageSquare } from 'lucide-react'
import { type ReactNode, type RefObject, useEffect, useMemo, useRef } from 'react'
import type { LocalAgentApprovalRequest, LocalAgentMessage, LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { AgentApprovalCard } from './AgentApprovalCard'
import { AgentToolRunGroup } from './AgentToolRunGroup'

type AgentConversationProps = {
  detail: LocalAgentRunDetail | null
  projectPath: string
  approval: LocalAgentApprovalRequest | null
  onApprovalDecision: (approved: boolean) => void
}

function AssistantMarkdown({ content, components, previewRootRef }: { content: string; components: ReturnType<typeof createMarkdownComponents>; previewRootRef: RefObject<HTMLDivElement | null> }) {
  return (
    <article className="agent-markdown code-markdown-content text-sm leading-7 text-[color:var(--color-foreground)]">
      <MarkdownPreviewSurface components={components} content={content} previewRootRef={previewRootRef} />
    </article>
  )
}

function UserMessage({ message }: { message: LocalAgentMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[78%] rounded-[20px] bg-[color:var(--color-accent)]/55 px-4 py-3 text-sm leading-6 text-[color:var(--color-foreground)] whitespace-pre-wrap break-words">{message.content}</div>
    </div>
  )
}

export function AgentConversation({ detail, projectPath, approval, onApprovalDecision }: AgentConversationProps) {
  const { t } = useI18n()
  const themeMode = useEffectiveTheme()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const components = useMemo(() => createMarkdownComponents({ activeRelativePath: null, enableMarkdownSyntaxHighlight: true, projectPath, themeMode }), [projectPath, themeMode])
  const messageCount = detail?.messages.length ?? 0
  const lastContentLength = detail?.messages[detail.messages.length - 1]?.content.length ?? 0
  const status = detail?.summary.status

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [detail?.summary.id])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 180
    if (nearBottom) element.scrollTop = element.scrollHeight
  }, [messageCount, status, approval?.approvalId, lastContentLength])

  if (!detail) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]">
          <BotMessageSquare className="h-5 w-5" strokeWidth={1.6} />
        </span>
        <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('localAgent.selectRun')}</p>
        <p className="max-w-[320px] text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('localAgent.selectRunHint')}</p>
      </div>
    )
  }

  const blocks: ReactNode[] = []
  let index = 0
  while (index < detail.messages.length) {
    const message = detail.messages[index]
    if (message.role === 'tool' && message.tool) {
      const group: LocalAgentMessage[] = []
      while (index < detail.messages.length && detail.messages[index].role === 'tool' && detail.messages[index].tool) {
        group.push(detail.messages[index])
        index += 1
      }
      blocks.push(<AgentToolRunGroup key={`tools-${group[0].id}`} messages={group} />)
      continue
    }
    if (message.role === 'user') {
      blocks.push(<UserMessage key={message.id} message={message} />)
    } else if (message.role === 'assistant' && message.content.trim()) {
      blocks.push(<AssistantMarkdown key={message.id} content={message.content} components={components} previewRootRef={scrollRef} />)
    }
    index += 1
  }

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto flex w-full max-w-[780px] flex-col gap-5">
        {blocks}
        {approval ? <AgentApprovalCard approval={approval} onDecision={onApprovalDecision} /> : null}
        {!approval && status === 'running' ? (
          <div className="flex items-center gap-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[color:var(--color-muted-foreground)]" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[color:var(--color-muted-foreground)] [animation-delay:150ms]" />
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[color:var(--color-muted-foreground)] [animation-delay:300ms]" />
            </span>
            {t('localAgent.thinking')}
          </div>
        ) : null}
      </div>
    </div>
  )
}
