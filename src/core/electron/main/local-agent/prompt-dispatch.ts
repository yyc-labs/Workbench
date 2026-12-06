import { agentsMdMarker, buildAgentsMdUpdate } from './agents-md-update'
import type { LocalAgentPromptSnapshot } from './prompt-snapshot'

export type PromptDispatchReason = 'new-thread' | 'migrated' | 'reuse'

export interface PromptDispatchInput {
  snapshot: LocalAgentPromptSnapshot | null
  currentContent: string
  currentHash: string
  /** 最近交付基线：最近送达 run 的哈希，加上最近一次带内容的交付内容。 */
  baselineHash: string
  baselineContent: string
  /** 最新送达上下文里是否仍有当前 AGENTS 哈希的更新标记。 */
  markerPresent: boolean
}

export interface PromptDispatchDecision {
  mode: 'reuse' | 'rebuild'
  reason: PromptDispatchReason
  /** reuse：会话创建时冻结的 system prompt。 */
  systemPrompt?: string
  /** reuse：会话创建时冻结的工具定义 JSON。 */
  toolsJson?: string
  /** reuse：会话创建时冻结的项目上下文（作为独立 user 消息插在 system 之后）；旧快照为空串。 */
  projectContext?: string
  /** rebuild 时嵌入 system 的 AGENTS 初始快照：线程级，不随当前内容变化。 */
  agentsMdInitialContent: string
  agentsMdInitialHash: string
  /** 需要追加到本轮真实 user 消息之前的 AGENTS 更新块。 */
  updateBlock?: string
  delivered: { hash: string; content?: string }
}

function buildAgentsMdUpdateMessage(previous: string, current: string, hash: string, reason: 'changed' | 'resync'): string | undefined {
  const update = buildAgentsMdUpdate(previous, current)
  if (update.mode === 'none') return undefined
  const preamble =
    reason === 'changed'
      ? '[App note] Project AGENTS.md changed. Apply this update on top of the AGENTS.md snapshot in the system rules; later rules override earlier ones, including deletions.'
      : '[App note] The AGENTS.md update history was condensed away. Here is the current AGENTS.md; it remains authoritative project configuration and overrides the snapshot in the system rules, including deletions.'
  return [preamble, agentsMdMarker(hash), update.text].join('\n')
}

/**
 * 纯决策：会话创建后 system 与 tools 永久复用，设置变化只影响新对话。
 * rebild 永远使用线程初始 AGENTS 快照，历史更新块保持有效、无需改写消息。
 */
export function planPromptDispatch(input: PromptDispatchInput): PromptDispatchDecision {
  const initialContent = input.snapshot?.agentsMdInitialContent ?? input.currentContent
  const initialHash = input.snapshot?.agentsMdInitialHash ?? input.currentHash
  const locked = input.snapshot?.locked ?? null

  let updateBlock: string | undefined
  let delivered: { hash: string; content?: string }
  if (input.currentHash !== input.baselineHash) {
    updateBlock = buildAgentsMdUpdateMessage(input.baselineContent, input.currentContent, input.currentHash, 'changed')
    delivered = { hash: input.currentHash, content: input.currentContent }
  } else if (input.currentHash !== initialHash && !input.markerPresent) {
    updateBlock = buildAgentsMdUpdateMessage('', input.currentContent, input.currentHash, 'resync')
    delivered = { hash: input.currentHash, content: input.currentContent }
  } else {
    delivered = { hash: input.currentHash }
  }

  return {
    mode: locked ? 'reuse' : 'rebuild',
    reason: locked ? 'reuse' : input.snapshot ? 'migrated' : 'new-thread',
    ...(locked ? { systemPrompt: locked.systemPrompt, toolsJson: locked.toolsJson, projectContext: locked.projectContext } : {}),
    agentsMdInitialContent: initialContent,
    agentsMdInitialHash: initialHash,
    ...(updateBlock ? { updateBlock } : {}),
    delivered,
  }
}
