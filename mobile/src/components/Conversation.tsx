import { useMemo } from 'react'
import { AgentTurnSegment, type AgentUiMessage, AgentUiProvider, type AgentUiServices, type AgentUiToolInfo, AgentUserMessage } from 'workbench-agent-ui'
import { agentUiTranslate } from '../lib/agentUiLabels'
import { isLegacyWebView } from '../lib/webviewSupport'
import type { ChatMessage, ToolView } from '../state/appStore'
import { Markdown } from './Markdown'

type Segment = { kind: 'user'; message: AgentUiMessage } | { kind: 'system'; message: AgentUiMessage } | { kind: 'assistant'; messages: AgentUiMessage[]; active: boolean }

function toolStatus(status: string): AgentUiToolInfo['status'] {
  if (status === 'pending') return 'running'
  if (status === 'running' || status === 'waiting-approval' || status === 'success' || status === 'failed' || status === 'rejected' || status === 'interrupted') return status
  if (status === 'cancelled' || status === 'timeout') return 'failed'
  return 'success'
}

function toUiTool(tool: ToolView, callId: string): AgentUiToolInfo {
  return {
    callId,
    name: tool.name,
    source: 'builtin',
    status: toolStatus(tool.status),
    summary: tool.summary,
    target: tool.target,
    detail: tool.detail,
    durationMs: tool.durationMs,
    errorCode: tool.errorCode,
  }
}

function toUiMessage(message: ChatMessage): AgentUiMessage {
  return {
    id: message.id,
    role: message.role === 'user' || message.role === 'assistant' || message.role === 'tool' || message.role === 'system' ? message.role : 'assistant',
    content: message.content,
    at: message.createdAt,
    reasoning: message.reasoning ?? undefined,
    tool: message.tool ? toUiTool(message.tool, message.id) : undefined,
  }
}

/** 按用户消息切轮：每轮的用户气泡与助手产出分开渲染，助手段内由共享组件再分折叠/正文。 */
function buildSegments(messages: ChatMessage[], activeRunId: string | null | undefined): Segment[] {
  const segments: Segment[] = []
  let assistant: AgentUiMessage[] = []
  let assistantActive = false
  const flush = () => {
    if (assistant.length === 0) return
    segments.push({ kind: 'assistant', messages: assistant, active: assistantActive })
    assistant = []
    assistantActive = false
  }
  for (const raw of messages) {
    const message = toUiMessage(raw)
    if (message.role === 'user') {
      flush()
      segments.push({ kind: 'user', message })
      continue
    }
    if (message.role === 'system') {
      flush()
      segments.push({ kind: 'system', message })
      continue
    }
    assistant.push(message)
    if (activeRunId && raw.runId === activeRunId) assistantActive = true
  }
  flush()
  return segments
}

type ConversationProps = { messages: ChatMessage[]; deltas: Record<string, { content: string; reasoning?: string }>; activeRunId?: string | null }

export function Conversation(props: ConversationProps) {
  // 共享对话组件依赖 Tailwind v4 的级联层/color-mix，老 WebView 加载不到；直接降级成纯文本，不硬撑布局。
  return isLegacyWebView() ? <LegacyConversation {...props} /> : <SharedConversation {...props} />
}

const TOOL_STATUS_LABELS: Record<string, string> = {
  running: '运行中',
  pending: '运行中',
  'waiting-approval': '等待审批',
  success: '完成',
  failed: '失败',
  rejected: '已拒绝',
  interrupted: '已中断',
  cancelled: '已取消',
  timeout: '超时',
}

function legacyToolText(tool: ToolView): string {
  const status = TOOL_STATUS_LABELS[tool.status] ?? tool.status
  const target = tool.target || tool.summary || ''
  return target ? `${target} · ${status}` : status
}

/** 老 WebView 的纯文本对话：用户气泡 + 助手 Markdown，思考与工具各占一行灰字。 */
function LegacyConversation({ messages, deltas }: ConversationProps) {
  const deltaList = Object.entries(deltas).filter(([, value]) => value.content.trim().length > 0)
  return (
    <>
      {messages.length === 0 && deltaList.length === 0 ? <div className="day">还没有消息</div> : null}
      {messages.map((message) => {
        if (message.role === 'user') {
          return (
            <div key={message.id} className="msg-user">
              <div className="bubble">{message.content}</div>
            </div>
          )
        }
        if (message.role === 'system') {
          return (
            <div key={message.id} className="day">
              {message.content || '上下文已压缩'}
            </div>
          )
        }
        if (message.role === 'tool') {
          return message.tool ? (
            <div key={message.id} className="tool-row">
              <span className="mono">{message.tool.name}</span>
              <span>{legacyToolText(message.tool)}</span>
            </div>
          ) : null
        }
        return (
          <div key={message.id}>
            {message.reasoning?.trim() ? <div className="reason">{message.reasoning}</div> : null}
            {message.content.trim() ? <Markdown text={message.content} /> : null}
          </div>
        )
      })}
      {deltaList.map(([id, delta]) => (
        <div key={`delta-${id}`}>
          {delta.reasoning ? <div className="reason">{delta.reasoning}</div> : null}
          <Markdown text={delta.content} />
        </div>
      ))}
    </>
  )
}

function SharedConversation({ messages, deltas, activeRunId }: ConversationProps) {
  const services = useMemo<AgentUiServices>(() => ({ t: agentUiTranslate }), [])
  const segments = buildSegments(messages, activeRunId)
  const deltaList = Object.entries(deltas).filter(([, value]) => value.content.trim().length > 0)
  return (
    <AgentUiProvider services={services}>
      {segments.length === 0 && deltaList.length === 0 ? <div className="day">还没有消息</div> : null}
      {segments.map((segment, index) => {
        if (segment.kind === 'user') return <AgentUserMessage key={segment.message.id} message={segment.message} />
        if (segment.kind === 'system') {
          return (
            <div key={segment.message.id} className="day">
              {segment.message.content || '上下文已压缩'}
            </div>
          )
        }
        const trailing = index === segments.length - 1
        return <AgentTurnSegment key={segment.messages[0]?.id ?? `segment-${index}`} messages={segment.messages} renderMarkdown={({ content }) => <Markdown text={content} />} trailing={trailing} live={trailing && segment.active} streamTool={null} pinnedToBottom />
      })}
      {deltaList.map(([id, delta]) => (
        <div key={`delta-${id}`}>
          {delta.reasoning ? <div className="reason">{delta.reasoning}</div> : null}
          <Markdown text={delta.content} />
        </div>
      ))}
    </AgentUiProvider>
  )
}
