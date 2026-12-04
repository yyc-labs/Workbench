/**
 * AGENTS.md 增量更新块：小改用行级 unified diff，大改直接给全文。
 * 更新块只负责「新版本长什么样」，system 里的旧快照保持不动。
 */

export type AgentsMdUpdateResult = { mode: 'none' } | { mode: 'diff' | 'full'; text: string }

const MAX_DIFF_CHARS = 3_000
const MAX_DIFF_LINES = 1_200
const CONTEXT_LINES = 3
const FULL_REWRITE_RATIO = 0.6

export const AGENTS_MD_MARKER_PREFIX = '<!-- agents-md-rev:'

export function agentsMdMarker(hash: string): string {
  return `${AGENTS_MD_MARKER_PREFIX} ${hash} -->`
}

function fullText(current: string): string {
  return current.trim() ? `Current AGENTS.md (full):\n${current}` : 'AGENTS.md is now empty or was removed; no project rules from the earlier AGENTS.md snapshot apply anymore.'
}

type Op = { type: ' ' | '-' | '+'; line: string }
type AnnotatedOp = Op & { oldNo: number; newNo: number }

function diffOps(previous: string[], current: string[]): Op[] {
  const n = previous.length
  const m = current.length
  const width = m + 1
  const dp = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] = previous[i] === current[j] ? dp[(i + 1) * width + j + 1] + 1 : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1])
    }
  }
  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (previous[i] === current[j]) {
      ops.push({ type: ' ', line: previous[i] })
      i += 1
      j += 1
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ type: '-', line: previous[i] })
      i += 1
    } else {
      ops.push({ type: '+', line: current[j] })
      j += 1
    }
  }
  while (i < n) ops.push({ type: '-', line: previous[i++] })
  while (j < m) ops.push({ type: '+', line: current[j++] })
  return ops
}

function annotate(ops: readonly Op[]): AnnotatedOp[] {
  const out: AnnotatedOp[] = []
  let oldNo = 1
  let newNo = 1
  for (const op of ops) {
    out.push({ ...op, oldNo, newNo })
    if (op.type !== '+') oldNo += 1
    if (op.type !== '-') newNo += 1
  }
  return out
}

function buildUnifiedDiff(previous: string[], current: string[]): string {
  const ops = annotate(diffOps(previous, current))
  const changed: number[] = []
  for (let index = 0; index < ops.length; index += 1) {
    if (ops[index].type !== ' ') changed.push(index)
  }
  const groups: Array<[number, number]> = []
  for (const index of changed) {
    const last = groups[groups.length - 1]
    if (last && index - last[1] <= CONTEXT_LINES * 2) last[1] = index
    else groups.push([index, index])
  }
  const lines: string[] = ['--- AGENTS.md (previous)', '+++ AGENTS.md (current)']
  for (const [first, last] of groups) {
    const start = Math.max(0, first - CONTEXT_LINES)
    const end = Math.min(ops.length - 1, last + CONTEXT_LINES)
    const slice = ops.slice(start, end + 1)
    const oldStart = slice[0].oldNo
    const newStart = slice[0].newNo
    const oldCount = slice.reduce((sum, op) => sum + (op.type === '+' ? 0 : 1), 0)
    const newCount = slice.reduce((sum, op) => sum + (op.type === '-' ? 0 : 1), 0)
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    for (const op of slice) lines.push(`${op.type}${op.line}`)
  }
  return lines.join('\n')
}

/** 生成更新正文；调用方负责加 [App note] 与版本标记。 */
export function buildAgentsMdUpdate(previous: string, current: string): AgentsMdUpdateResult {
  if (previous === current) return { mode: 'none' }
  if (!current.trim() || !previous.trim()) return { mode: 'full', text: fullText(current) }
  const previousLines = previous.split('\n')
  const currentLines = current.split('\n')
  if (previousLines.length > MAX_DIFF_LINES || currentLines.length > MAX_DIFF_LINES) {
    return { mode: 'full', text: fullText(current) }
  }
  const diff = buildUnifiedDiff(previousLines, currentLines)
  const rewriteCap = Math.max(400, current.length * FULL_REWRITE_RATIO)
  if (diff.length > MAX_DIFF_CHARS || diff.length > rewriteCap) {
    return { mode: 'full', text: fullText(current) }
  }
  return { mode: 'diff', text: diff }
}
