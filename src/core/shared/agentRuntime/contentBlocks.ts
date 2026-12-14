/**
 * 结构化消息块的归约（纯函数，docs/reference/agent-runtime-architecture.md §4.4）。
 *
 * 规则：
 * - append 只表示同一块的增量文本（text / reasoning / terminal 输出）；
 * - update 改状态与元数据，update 缺省字段不覆盖已有值；
 * - replace 整体替换（工具结果、Diff 重算）；
 * - 块 id 必须稳定：优先协议 id（按 kind 加前缀避免 tool-call 与 tool-result 撞车），
 *   否则由 (messageId, 序位, kind) 派生。
 * 归约本身按 blockId upsert；重复事件的去重由事件存储的 eventId 负责。
 */
import type { AgentContentBlock, AgentContentBlockOp, AgentRuntimeMessage, AgentTextBlock, AgentReasoningBlock, AgentTerminalBlock } from './types'

export interface ContentBlockIdInput {
  /** 协议提供的稳定 id：content index / toolCallId / terminalId */
  protocolBlockId?: string
  messageId: string
  /** 消息内块序位，从 0 起 */
  index: number
  kind: string
}

export function deriveContentBlockId(input: ContentBlockIdInput): string {
  const protocolId = input.protocolBlockId?.trim()
  if (protocolId) return `${input.kind}:${protocolId}`
  return `${input.messageId}:${Math.max(0, Math.floor(input.index))}:${input.kind}`
}

function stripUndefined<T extends object>(value: T): Partial<T> {
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) result[key] = item
  }
  return result as Partial<T>
}

function isIncrementalTextBlock(block: AgentContentBlock): block is AgentTextBlock | AgentReasoningBlock {
  return block.kind === 'text' || block.kind === 'reasoning'
}

function mergeUpdate(existing: AgentContentBlock, incoming: AgentContentBlock): AgentContentBlock {
  if (existing.kind !== incoming.kind) return incoming
  const merged = { ...stripUndefined(existing), ...stripUndefined(incoming) }
  return merged as AgentContentBlock
}

function mergeAppend(existing: AgentContentBlock, incoming: AgentContentBlock): AgentContentBlock {
  if (existing.kind !== incoming.kind) return incoming
  if (isIncrementalTextBlock(existing) && isIncrementalTextBlock(incoming)) {
    return { ...incoming, text: existing.text + incoming.text, status: incoming.status ?? existing.status } as AgentContentBlock
  }
  if (existing.kind === 'terminal' && incoming.kind === 'terminal') {
    const left = existing as AgentTerminalBlock
    const right = incoming as AgentTerminalBlock
    return { ...right, output: left.output + right.output, exitCode: right.exitCode ?? left.exitCode, status: right.status ?? left.status } as AgentContentBlock
  }
  return mergeUpdate(existing, incoming)
}

/** 单块归约；未找到时按 upsert 追加到末尾。返回新数组，不修改入参。 */
export function applyContentBlockOp(blocks: readonly AgentContentBlock[], op: AgentContentBlockOp, block: AgentContentBlock): AgentContentBlock[] {
  const index = blocks.findIndex((item) => item.blockId === block.blockId)
  if (index < 0) return [...blocks, block]
  const existing = blocks[index]
  const next = op === 'append' ? mergeAppend(existing, block) : op === 'replace' ? block : mergeUpdate(existing, block)
  const result = blocks.slice()
  result[index] = next
  return result
}

/** 批量 upsert（每块按 update 语义合并），用于快照重建。 */
export function upsertContentBlocks(blocks: readonly AgentContentBlock[], incoming: readonly AgentContentBlock[]): AgentContentBlock[] {
  let next = blocks as readonly AgentContentBlock[]
  for (const block of incoming) next = applyContentBlockOp(next, 'update', block)
  return next as AgentContentBlock[]
}

export function findContentBlock(blocks: readonly AgentContentBlock[] | undefined, blockId: string): AgentContentBlock | undefined {
  return blocks?.find((block) => block.blockId === blockId)
}

/** 旧 `AgentUiMessage.content` 的投影：只拼接 text 块，块之间空一行。 */
export function projectMessageText(blocks: readonly AgentContentBlock[] | undefined): string {
  if (!blocks?.length) return ''
  return blocks
    .filter((block): block is AgentTextBlock => block.kind === 'text')
    .map((block) => block.text)
    .filter((text) => text.length > 0)
    .join('\n\n')
}

/** 旧 `AgentUiMessage.reasoning` 的投影：只拼接 reasoning 块。 */
export function projectMessageReasoning(blocks: readonly AgentContentBlock[] | undefined): string {
  if (!blocks?.length) return ''
  return blocks
    .filter((block): block is AgentReasoningBlock => block.kind === 'reasoning')
    .map((block) => block.text)
    .filter((text) => text.length > 0)
    .join('\n\n')
}

/** 由块投影回填旧消息字段；原始块保留，不因兼容旧组件而丢弃。 */
export function withProjectedMessageFields(message: AgentRuntimeMessage): AgentRuntimeMessage {
  if (!message.blocks?.length) return message
  return { ...message, content: projectMessageText(message.blocks), reasoning: projectMessageReasoning(message.blocks) || message.reasoning }
}
