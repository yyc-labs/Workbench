import { useMemo } from 'react'
import { AgentTurnSegment, type AgentUiMessage, AgentUiProvider, type AgentUiServices, type AgentUiToolInfo, AgentUserMessage } from 'workbench-agent-ui'
import { agentUiTranslate } from '../lib/agentUiLabels'
import { isLegacyWebView } from '../lib/webviewSupport'
import type { ChatMessage, ToolView } from '../state/appStore'
import { Markdown } from './Markdown'
import { SubagentTraceView } from './SubagentTraceView'
import { ThinkingRow } from './ThinkingRow'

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
    ...(tool.subagent ? { subagent: tool.subagent } : {}),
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
function buildSegments(messages: ChatMessage[], activeRunId: string | null | undefined, liveDeltas: AgentUiMessage[]): Segment[] {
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
  // 流式增量（还没落盘的那条助手消息）接在当前这一轮的助手段里，而不是在正文末尾另起一块：
  // 思考跟着工作过程折叠、正文按顺序流式展开，和桌面端走同一条渲染流水线。
  if (liveDeltas.length > 0) {
    const tail = segments[segments.length - 1]
    if (tail && tail.kind === 'assistant') segments[segments.length - 1] = { ...tail, messages: [...tail.messages, ...liveDeltas], active: true }
    else segments.push({ kind: 'assistant', messages: liveDeltas, active: true })
  }
  return segments
}

type ConversationProps = {
  messages: ChatMessage[]
  deltas: Record<string, { content: string; reasoning?: string }>
  activeRunId?: string | null
  /** 正文里项目内相对链接的出口（文件页预览）；不传则链接点击被吃掉，不跳转。 */
  onOpenFile?: (path: string) => void
  /** 对话是否贴底：贴底时工作过程跑完才自动收起（与桌面同一规则）。 */
  pinnedToBottom?: boolean
}

/** 只要有正文或思考就显示：只看 content 时，纯思考阶段（还没出正文）会什么都看不到。 */
function visibleDeltas(deltas: ConversationProps['deltas']): Array<[string, { content: string; reasoning?: string }]> {
  return Object.entries(deltas).filter(([, value]) => value.content.trim().length > 0 || (value.reasoning ?? '').trim().length > 0)
}

/**
 * 流式增量 → 一条「还没落盘」的助手消息：id 直接用 message id（落盘后同一个 id 接管，行 key 不跳），
 * 思考与正文分别交给共享段组件按工作过程/正文渲染。
 */
function liveDeltasToMessages(deltas: ConversationProps['deltas']): AgentUiMessage[] {
  return visibleDeltas(deltas).map(([id, delta]) => ({ id, role: 'assistant' as const, content: delta.content, reasoning: delta.reasoning, at: Date.now() }))
}

/**
 * `update_plan` 只作为输入卡上方的计划 chip 展示，不进对话流（与桌面同一规则）；
 * 消息里没有计划工具时直接返回原数组，避免每帧都重建。
 */
function withoutPlanTools(messages: ChatMessage[]): ChatMessage[] {
  const hasPlanTool = messages.some((message) => message.role === 'tool' && message.tool?.name === 'update_plan')
  if (!hasPlanTool) return messages
  return messages.filter((message) => !(message.role === 'tool' && message.tool?.name === 'update_plan'))
}

export function Conversation(props: ConversationProps) {
  const messages = useMemo(() => withoutPlanTools(props.messages), [props.messages])
  const scoped: ConversationProps = messages === props.messages ? props : { ...props, messages }
  // 共享对话组件依赖 Tailwind v4 的级联层/color-mix，老 WebView 加载不到；直接降级成纯文本，不硬撑布局。
  return isLegacyWebView() ? <LegacyConversation {...scoped} /> : <SharedConversation {...scoped} />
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

/** 老 WebView 的纯文本对话：用户气泡 + 助手 Markdown；思考折成一行摘要，工具各占一行灰字。 */
function LegacyConversation({ messages, deltas, activeRunId, onOpenFile }: ConversationProps) {
  const deltaList = visibleDeltas(deltas)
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
            {message.reasoning?.trim() ? <ThinkingRow text={message.reasoning} live={Boolean(activeRunId && message.runId === activeRunId)} /> : null}
            {message.content.trim() ? <Markdown text={message.content} onOpenFile={onOpenFile} /> : null}
          </div>
        )
      })}
      {deltaList.map(([id, delta]) => (
        <div key={`delta-${id}`}>
          {delta.reasoning?.trim() ? <ThinkingRow text={delta.reasoning} live /> : null}
          {delta.content.trim() ? <Markdown text={delta.content} onOpenFile={onOpenFile} /> : null}
        </div>
      ))}
    </>
  )
}

function SharedConversation({ messages, deltas, activeRunId, onOpenFile, pinnedToBottom = true }: ConversationProps) {
  // 子 Agent 轨迹：共享卡片负责折叠与标题，正文（只读）由手机自己拉。
  const services = useMemo<AgentUiServices>(() => ({ t: agentUiTranslate, renderSubagentTrace: (transcriptPath: string) => <SubagentTraceView path={transcriptPath} /> }), [])
  // 流式增量直接拼进当前这一轮的助手段；不再在正文末尾另挂一块「贴在输入框上方」的流式区。
  const liveDeltas = useMemo(() => liveDeltasToMessages(deltas), [deltas])
  const segments = buildSegments(messages, activeRunId, liveDeltas)
  return (
    <AgentUiProvider services={services}>
      {segments.length === 0 ? <div className="day">还没有消息</div> : null}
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
        return (
          <AgentTurnSegment
            key={segment.messages[0]?.id ?? `segment-${index}`}
            messages={segment.messages}
            renderMarkdown={({ content }) => <Markdown text={content} onOpenFile={onOpenFile} />}
            trailing={trailing}
            live={trailing && segment.active}
            running={trailing && segment.active}
            streamTool={null}
            pinnedToBottom={pinnedToBottom}
          />
        )
      })}
    </AgentUiProvider>
  )
}
