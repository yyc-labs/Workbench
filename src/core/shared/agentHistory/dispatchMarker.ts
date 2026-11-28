/**
 * Dispatch anchor (plan 20 follow-up).
 *
 * Launching an agent CLI is fire-and-forget: the runtime spawn ignores stdio and the CLI
 * runs in its own terminal window, so the app never sees the session id at launch time.
 * The only place the id exists is the scanned session row. To connect "I dispatched this
 * record" with "the session the scan found", both dispatch chains write a stable marker at
 * the head of the initial prompt, which becomes part of the session's first user message
 * (and therefore its title / early preview) once the file is scanned.
 */

/** 记录 id 天生带前缀（`req-*` 之外的需求 slug、`hnd-*` 哈希），方括号闭合使其不会被相邻 id 误命中。 */
export function agentDispatchMarker(id: string): string {
  return `[#${id}]`
}

export interface AgentDispatchAnchorSource {
  sessionKey: string
  title?: string | null
  previewMessages?: { role: string; text: string }[]
}

/** 锚点出现在标题或任一预览消息里即认定同一会话（标题各家截到 120 字，故行首标记一定可见）。 */
export function hasAgentDispatchMarker(source: AgentDispatchAnchorSource, id: string): boolean {
  const marker = agentDispatchMarker(id)
  if (source.title?.includes(marker)) return true
  return (source.previewMessages ?? []).some((message) => message.text.includes(marker))
}

/**
 * 命中即返回，入参顺序即优先级（会话缓存按 `updated_at DESC`，所以重派多条时取最近活跃的那条）。
 * 认不出时返回 null：长会话把首条消息滚出预览、或 CLI 自己改写了标题，属预期内的漏认，调用方需给出兜底路径。
 */
export function findSessionByDispatchMarker<T extends AgentDispatchAnchorSource>(sources: readonly T[], id: string): T | null {
  for (const source of sources) {
    if (hasAgentDispatchMarker(source, id)) return source
  }
  return null
}

/** 记录 id 的合法形状：`req-*` slug、`hnd-<16hex>` 哈希都落在这个字符集里。 */
export const AGENT_DISPATCH_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/

const MARKER_IN_TEXT_PATTERN = /\[#([A-Za-z0-9._-]{1,80})\]/

/**
 * 反向解析：从标题/正文里取出锚点带的记录 id（渲染层据此把会话对上转交记录）。
 * 入参顺序即优先级，第一个命中的返回；畸形 id 不算命中。
 */
export function extractAgentDispatchMarkerId(...sources: (string | null | undefined)[]): string | null {
  for (const source of sources) {
    if (!source) continue
    const matched = MARKER_IN_TEXT_PATTERN.exec(source)?.[1]
    if (matched && AGENT_DISPATCH_ID_PATTERN.test(matched)) return matched
  }
  return null
}
