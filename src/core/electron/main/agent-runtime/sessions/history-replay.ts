/**
 * 历史回放去重（docs/reference/agent-runtime-architecture.md §6.3 恢复路径）。
 *
 * CodeBuddy 等 ACP Agent 的 session/load 会在响应之后把整段历史再流式回放一遍，边界是
 * `session_info_update` 的 `codebuddy.ai/historyReplay = start/end`。回放块是 Agent 侧历史的副本：
 * 本地此前已经有事件时整块丢弃，避免重启恢复后同一段对话重复出现；
 * 块出现在日志开头（首次从 Agent 侧导入、本地还没有历史）时保留。
 */

const REPLAY_MARKER = 'codebuddy.ai/historyReplay'

function replayMarkerOf(event: unknown): 'start' | 'end' | null {
  if (typeof event !== 'object' || event === null) return null
  const record = event as Record<string, unknown>
  if (record.kind !== 'session_info_update') return null
  const raw = record.raw
  if (typeof raw !== 'object' || raw === null) return null
  const meta = (raw as Record<string, unknown>)._meta
  if (typeof meta !== 'object' || meta === null) return null
  const marker = (meta as Record<string, unknown>)[REPLAY_MARKER]
  return marker === 'start' || marker === 'end' ? marker : null
}

export function stripReplayedHistory<T extends { event: unknown }>(envelopes: readonly T[]): T[] {
  let depth = 0
  let hasLocalHistory = false
  let keepBlock = true
  const out: T[] = []
  for (const envelope of envelopes) {
    const marker = replayMarkerOf(envelope.event)
    if (marker === 'start') {
      if (depth === 0) keepBlock = !hasLocalHistory
      depth += 1
      if (keepBlock) out.push(envelope)
      continue
    }
    if (marker === 'end') {
      depth = Math.max(0, depth - 1)
      if (keepBlock) out.push(envelope)
      continue
    }
    if (depth > 0) {
      if (keepBlock) out.push(envelope)
      continue
    }
    hasLocalHistory = true
    out.push(envelope)
  }
  return out
}
