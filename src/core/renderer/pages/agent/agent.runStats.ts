import type { LocalAgentJournalEntry, LocalAgentRunDetail } from '../../../shared/localAgent/types'

export interface RunToolTypeStat {
  name: string
  count: number
  totalMs: number
}

export interface RunSlowTool {
  name: string
  args: string
  ms: number
}

export interface RunStats {
  title: string
  status: string
  steps: number
  durationMs: number | null
  model: { calls: number; totalMs: number; avgMs: number; maxMs: number }
  tools: { calls: number; totalMs: number; byType: RunToolTypeStat[]; slowest: RunSlowTool[] }
  tokens: { input: number; output: number; cached: number; reasoning: number; cacheRate: number } | null
  context: { tokens: number | null; sent: number | null; total: number | null; compressions: number }
}

export interface RunThreadUsage {
  runs: number
  durationMs: number
  tokens: { input: number; output: number; cached: number; reasoning: number; cacheRate: number; calls: number } | null
}

/** 当前会话（同一 thread 的全部运行）的累计消耗：每轮的 usage 本身就是累计值，直接相加即可。 */
export function buildThreadUsage(turns: LocalAgentRunDetail[]): RunThreadUsage {
  let durationMs = 0
  let input = 0
  let output = 0
  let cached = 0
  let reasoning = 0
  let calls = 0
  let hasUsage = false
  for (const turn of turns) {
    if (turn.summary.endedAt) durationMs += Math.max(0, turn.summary.endedAt - turn.summary.startedAt)
    const usage = turn.summary.usage
    if (!usage) continue
    hasUsage = true
    input += usage.inputTokens
    output += usage.outputTokens
    cached += usage.cachedInputTokens ?? 0
    reasoning += usage.reasoningTokens ?? 0
    calls += usage.calls
  }
  return {
    runs: turns.length,
    durationMs,
    tokens: hasUsage ? { input, output, cached, reasoning, calls, cacheRate: input > 0 ? cached / input : 0 } : null,
  }
}

function numberField(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 慢调用只展示命令或路径本身，别把 reason/timeoutSec 之类的参数一起糊上来。 */
function summarizeArgs(raw: string): string {
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed.command === 'string') return parsed.command
    if (typeof parsed.path === 'string') return parsed.path
    return raw
  } catch {
    return raw
  }
}

const SLOWEST_LIMIT = 5

/** 从落盘审计日志还原一次运行的耗时画像：模型等待、工具等待、token 与上下文各占多少。 */
export function buildRunStats(detail: LocalAgentRunDetail): RunStats {
  const summary = detail.summary
  const journal: LocalAgentJournalEntry[] = detail.journal ?? []

  const modelDurations: number[] = []
  const toolDurations: Array<{ name: string; ms: number; args: string }> = []
  const callArgs = new Map<string, string>()
  let compressions = 0

  for (const entry of journal) {
    const data = entry as Record<string, unknown>
    if (entry.type === 'tool.call' && typeof data.callId === 'string') callArgs.set(data.callId, stringField(data.argsPreview))
    if (entry.type === 'tool.result') {
      const ms = numberField(data.durationMs)
      if (ms !== null) toolDurations.push({ name: stringField(data.name), ms, args: summarizeArgs(callArgs.get(stringField(data.callId)) ?? '') })
    }
    if (entry.type === 'model.response') {
      const ms = numberField(data.durationMs)
      if (ms !== null) modelDurations.push(ms)
    }
    if (entry.type === 'context.compress') compressions += 1
  }

  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const byTypeMap = new Map<string, RunToolTypeStat>()
  for (const item of toolDurations) {
    const current = byTypeMap.get(item.name) ?? { name: item.name, count: 0, totalMs: 0 }
    current.count += 1
    current.totalMs += item.ms
    byTypeMap.set(item.name, current)
  }

  const usage = summary.usage
  return {
    title: summary.title,
    status: summary.status,
    steps: summary.step,
    durationMs: summary.endedAt ? summary.endedAt - summary.startedAt : null,
    model: {
      calls: modelDurations.length,
      totalMs: sum(modelDurations),
      avgMs: modelDurations.length > 0 ? Math.round(sum(modelDurations) / modelDurations.length) : 0,
      maxMs: modelDurations.length > 0 ? Math.max(...modelDurations) : 0,
    },
    tools: {
      calls: toolDurations.length,
      totalMs: sum(toolDurations.map((item) => item.ms)),
      byType: [...byTypeMap.values()].sort((a, b) => b.totalMs - a.totalMs),
      slowest: [...toolDurations].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST_LIMIT),
    },
    tokens: usage
      ? {
          input: usage.inputTokens,
          output: usage.outputTokens,
          cached: usage.cachedInputTokens ?? 0,
          reasoning: usage.reasoningTokens ?? 0,
          cacheRate: usage.inputTokens > 0 ? (usage.cachedInputTokens ?? 0) / usage.inputTokens : 0,
        }
      : null,
    context: {
      tokens: summary.contextTokens ?? null,
      sent: summary.sentMessages ?? null,
      total: summary.totalMessages ?? null,
      compressions,
    },
  }
}

function seconds(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/** token 量级动辄百万，统一折成 k / m，去掉无意义的尾零。 */
export function formatCompactCount(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const trimZeros = (text: string) => text.replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1')
  const abs = Math.abs(value)
  if (abs < 1_000) return String(Math.round(value))
  if (abs < 1_000_000) return `${trimZeros((value / 1_000).toFixed(1))}k`
  return `${trimZeros((value / 1_000_000).toFixed(2))}M`
}

type Translate = (key: string, values?: Record<string, string>) => string

/**
 * 生成可以直接粘进对话的纯文本摘要：不用截图，复制出来就能对比两次运行慢在哪。
 * 文案走 t()，保持界面语言一致。
 */
export function formatRunStats(stats: RunStats, t: Translate, thread?: RunThreadUsage): string {
  const lines: string[] = []
  lines.push(`${t('localAgent.stats.title')} · ${stats.title}`)
  lines.push(`${t('localAgent.stats.status')} ${stats.status} · ${t('localAgent.stats.steps')} ${stats.steps} · ${t('localAgent.stats.duration')} ${seconds(stats.durationMs)}`)
  lines.push(`${t('localAgent.stats.model')} ${stats.model.calls} · ${t('localAgent.stats.total')} ${seconds(stats.model.totalMs)} · ${t('localAgent.stats.avg')} ${seconds(stats.model.avgMs)} · ${t('localAgent.stats.max')} ${seconds(stats.model.maxMs)}`)
  lines.push(`${t('localAgent.stats.tools')} ${stats.tools.calls} · ${t('localAgent.stats.total')} ${seconds(stats.tools.totalMs)}`)
  if (stats.tools.slowest.length > 0) {
    lines.push(`  ${t('localAgent.stats.slowest')}:`)
    for (const item of stats.tools.slowest) {
      lines.push(`  - ${item.name} ${seconds(item.ms)}${item.args ? `: ${item.args.slice(0, 120)}` : ''}`)
    }
  }
  if (stats.tools.byType.length > 0) {
    lines.push(`  ${t('localAgent.stats.byType')}: ${stats.tools.byType.map((item) => `${item.name} ${item.count} (${seconds(item.totalMs)})`).join(' · ')}`)
  }
  if (stats.tokens) {
    lines.push(
      `${t('localAgent.stats.tokens')} ${t('localAgent.stats.input')} ${formatCompactCount(stats.tokens.input)} (${t('localAgent.stats.cached')} ${formatCompactCount(stats.tokens.cached)} · ${(stats.tokens.cacheRate * 100).toFixed(1)}%) · ${t('localAgent.stats.output')} ${formatCompactCount(stats.tokens.output)} · ${t('localAgent.stats.reasoning')} ${formatCompactCount(stats.tokens.reasoning)}`,
    )
  }
  const context = stats.context
  const sent = context.sent !== null && context.total !== null ? `${context.sent}/${context.total}` : '—'
  lines.push(`${t('localAgent.stats.context')} ${context.tokens !== null ? formatCompactCount(context.tokens) : '—'} · ${t('localAgent.stats.sent')} ${sent} · ${t('localAgent.stats.compressions')} ${context.compressions}`)
  if (thread?.tokens) {
    lines.push(
      `${t('localAgent.stats.thread')} ${thread.runs} ${t('localAgent.stats.runs')} · ${t('localAgent.stats.model')} ${thread.tokens.calls} · ${t('localAgent.stats.input')} ${formatCompactCount(thread.tokens.input)} (${t('localAgent.stats.cached')} ${formatCompactCount(thread.tokens.cached)} · ${(thread.tokens.cacheRate * 100).toFixed(1)}%) · ${t('localAgent.stats.output')} ${formatCompactCount(thread.tokens.output)} · ${t('localAgent.stats.reasoning')} ${formatCompactCount(thread.tokens.reasoning)}`,
    )
  }
  return lines.join('\n')
}
