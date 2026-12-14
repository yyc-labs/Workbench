/**
 * 手机端统一会话的展示转换（docs/reference/agent-runtime-architecture.md §13.7）。
 *
 * 徽标、输入区形态与队列动作全部来自 shared/agentRuntime 的门控函数，
 * 手机只负责把 AgentThreadSnapshot 转成现有 Conversation 能吃的消息结构。
 */
import type { AgentContentBlock, AgentPlanSnapshot, AgentRuntimeMessage, AgentSessionMeta, AgentSessionRef, AgentThreadSnapshot, AgentTurnState } from 'workbench-agent-runtime'
import { deriveComposerMode, deriveSessionBadges, type AgentRuntimeBadgeKind } from 'workbench-agent-runtime'
import type { ChatMessage, ToolView } from '../state/appStore'
import type { PlanItem } from './agentPlan'

/** 正文流式期间的统一 runId：Conversation 靠它把当前这一轮的助手段标成进行中。 */
export const RUNTIME_ACTIVE_RUN_ID = '__runtime-active__'

const AGENT_LABELS: Record<string, string> = {
  native: '本机 Agent',
  qodercn: 'Qoder CN',
  codebuddy: 'CodeBuddy',
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

export function runtimeAgentLabel(meta: AgentSessionMeta): string {
  return AGENT_LABELS[meta.ref.agentId] ?? meta.ref.agentId
}

export function runtimeProtocolLabel(meta: AgentSessionMeta): string {
  switch (meta.capabilities.protocol) {
    case 'native':
      return '本机'
    case 'acp':
      return 'ACP'
    case 'transcript':
      return 'CLI'
    default:
      return ''
  }
}

const BADGE_LABELS: Record<AgentRuntimeBadgeKind, string> = {
  running: '运行中',
  queued: '排队中',
  'waiting-approval': '待审批',
  failed: '失败',
  disconnected: '已断开',
  'auth-required': '需登录',
  archived: '已归档',
  readonly: '只读',
}

export function runtimeBadges(meta: AgentSessionMeta): Array<{ kind: AgentRuntimeBadgeKind; label: string }> {
  return deriveSessionBadges(meta).map((badge) => ({ kind: badge.kind, label: BADGE_LABELS[badge.kind] }))
}

export type RuntimeComposerMode = ReturnType<typeof deriveComposerMode>

export function runtimeComposerMode(snapshot: AgentThreadSnapshot | null | undefined): RuntimeComposerMode {
  return deriveComposerMode(snapshot)
}

export function runtimeTurnActive(turn: AgentTurnState | undefined): boolean {
  return turn?.status === 'running' || turn?.status === 'waiting-approval'
}

export function runtimeSessionActive(meta: AgentSessionMeta | undefined): boolean {
  return Boolean(meta && meta.state !== 'archived' && (runtimeTurnActive(meta.turn) || meta.turn.status === 'queued'))
}

/** 只读来源（CLI transcript）没有可操作内容，不进入会话列表。 */
export function runtimeSessionActionable(meta: AgentSessionMeta): boolean {
  return meta.capabilities.actions.send === true
}

export function runtimeTurnLabel(meta: AgentSessionMeta): string {
  switch (meta.turn.status) {
    case 'running':
      return '运行中'
    case 'queued':
      return '排队中'
    case 'waiting-approval':
      return '待审批'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
    case 'completed':
      return '已完成'
    default:
      return meta.state === 'archived' ? '已归档' : '空闲'
  }
}

export function runtimeQueuedCount(snapshot: AgentThreadSnapshot | null | undefined): number {
  return snapshot?.queue.length ?? 0
}

/** 计划快照 → 手机计划 chip 的数据结构（状态名对齐现有 PlanSheet）。 */
export function runtimePlan(plan: AgentPlanSnapshot | undefined): PlanItem[] | null {
  if (!plan) return null
  if (plan.kind === 'markdown') {
    const lines = plan.markdown
      .split('\n')
      .map((line) => line.replace(/^[-*]\s*(\[[ xX]\]\s*)?/, '').trim())
      .filter(Boolean)
    return lines.length ? lines.map((content) => ({ content, status: 'pending' })) : null
  }
  if (!plan.items.length) return null
  return plan.items.map((item) => ({
    content: item.content,
    status: item.status === 'completed' ? 'done' : item.status === 'in-progress' ? 'in_progress' : 'pending',
  }))
}

function blockDetail(blocks: AgentContentBlock[] | undefined): string | undefined {
  if (!blocks?.length) return undefined
  const parts: string[] = []
  for (const block of blocks) {
    if (block.kind === 'terminal') {
      const exit = block.exitCode === undefined ? '' : ` (exit ${block.exitCode})`
      parts.push(`$ ${block.terminalId}${exit}\n${block.output}`)
    } else if (block.kind === 'diff') {
      parts.push([block.path, block.oldText ? `- ${block.oldText}` : '', block.newText ? `+ ${block.newText}` : ''].filter(Boolean).join('\n'))
    } else if (block.kind === 'tool-result' && block.rawOutput !== undefined) {
      parts.push(typeof block.rawOutput === 'string' ? block.rawOutput : JSON.stringify(block.rawOutput, null, 2))
    }
  }
  return parts.length ? parts.join('\n\n') : undefined
}

function toolView(message: AgentRuntimeMessage): ToolView | null {
  const tool = message.tool
  if (!tool) return null
  return {
    name: tool.name,
    status: tool.status,
    summary: tool.summary ?? message.content,
    target: tool.target,
    detail: tool.detail ?? blockDetail(message.blocks),
    durationMs: tool.durationMs,
    errorCode: tool.errorCode,
    ...(tool.plan?.length ? { plan: tool.plan } : {}),
    ...(tool.subagent ? { subagent: tool.subagent } : {}),
  }
}

function imageNote(message: AgentRuntimeMessage): string {
  const count = (message.blocks ?? []).filter((block) => block.kind === 'image' || block.kind === 'resource').length
  if (!count) return ''
  return message.content ? '' : `（收到 ${count} 张图片，可在电脑端查看）`
}

/** AgentRuntimeMessage → 手机对话消息；工具消息保留原始状态，正文与思考走现有渲染。 */
export function runtimeMessageToChat(message: AgentRuntimeMessage, active: boolean): ChatMessage {
  const tool = toolView(message)
  const content = tool ? (tool.summary ?? tool.name) : `${message.content}${imageNote(message)}`
  return {
    id: message.id,
    runId: message.pending && active ? RUNTIME_ACTIVE_RUN_ID : '',
    role: message.role,
    content,
    reasoning: tool ? null : (message.reasoning ?? null),
    tool,
    createdAt: message.at,
  }
}

export function runtimeMessages(snapshot: AgentThreadSnapshot | null | undefined): ChatMessage[] {
  if (!snapshot) return []
  const active = runtimeTurnActive(snapshot.session.turn)
  return snapshot.messages.filter((message) => message.role !== 'tool' || message.tool).map((message) => runtimeMessageToChat(message, active))
}

export function runtimeSnapshotTitle(snapshot: AgentThreadSnapshot | null | undefined, fallback = '会话'): string {
  return snapshot?.session.title || fallback
}

/** 会话目录排序：运行中的排前面，其余按最近活跃。 */
export function orderRuntimeSessions(sessions: AgentSessionMeta[]): AgentSessionMeta[] {
  const rank = (meta: AgentSessionMeta): number => (runtimeTurnActive(meta.turn) ? 0 : meta.turn.status === 'queued' ? 1 : 2)
  return [...sessions].sort((left, right) => rank(left) - rank(right) || right.updatedAt - left.updatedAt)
}

/** 项目选择器排序：最近有会话的项目排前面，没会话的保持电脑端顺序。 */
export function orderProjectsByLastRuntimeSession<T extends { id: string }>(projects: T[], sessions: AgentSessionMeta[]): T[] {
  const latest = new Map<string, number>()
  for (const session of sessions) {
    if (session.state === 'archived' || !session.ref.projectId) continue
    const current = latest.get(session.ref.projectId) ?? 0
    if (session.updatedAt > current) latest.set(session.ref.projectId, session.updatedAt)
  }
  return projects
    .map((project, index) => ({ project, index, at: latest.get(project.id) ?? 0 }))
    .sort((left, right) => (left.at === right.at ? left.index - right.index : right.at - left.at))
    .map((entry) => entry.project)
}

// ── 路由编码：ref 里有 NUL 分隔键，URL 上改用 base64url(JSON) ─────────

export function encodeSessionRef(ref: AgentSessionRef): string {
  const json = JSON.stringify(ref)
  const bytes = new TextEncoder().encode(json)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function encodeRuntimeRef(meta: AgentSessionMeta): string {
  return encodeSessionRef(meta.ref)
}

export function decodeRuntimeRef(value: string): AgentSessionMeta['ref'] | null {
  try {
    const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { agentId?: unknown; connectionId?: unknown; projectId?: unknown; sessionId?: unknown }
    if (typeof parsed.agentId !== 'string' || typeof parsed.connectionId !== 'string' || typeof parsed.sessionId !== 'string') return null
    return { agentId: parsed.agentId, connectionId: parsed.connectionId, projectId: typeof parsed.projectId === 'string' ? parsed.projectId : null, sessionId: parsed.sessionId }
  } catch {
    return null
  }
}
