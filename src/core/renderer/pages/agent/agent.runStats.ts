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

export interface RunSubagentStat {
  /** 子代理调用次数（含嵌套层）。 */
  calls: number
  /** 子代理自己的模型请求：次数与总耗时（各层各自计，不重复）。 */
  modelCalls: number
  modelMs: number
  /** 子代理自己的工具调用：次数与总耗时；run_subagent 本身的墙钟已计入主 Agent，这里排除。 */
  toolCalls: number
  toolMs: number
  /** 子代理树的 token 汇总（按 depth=1 求和，已含嵌套层）。 */
  tokens: { input: number; output: number; cached: number; reasoning: number } | null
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
  /** 子代理消耗：运行统计里单列，不参与上方「模型 / 工具」占比（那两项只算主 Agent）。 */
  subagents: RunSubagentStat | null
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
  // 子代理单独计：main 的模型/工具统计只算主 Agent，子代理的事件带 `subagent.` 前缀，以前整段被丢掉了。
  const subagent = { calls: 0, finished: 0, modelCalls: 0, modelMs: 0, toolCalls: 0, toolMs: 0, input: 0, output: 0, cached: 0, reasoning: 0, hasTokens: false }
  // 主 Agent 的 token 从日志里的逐次请求累加：summary.usage 在某些历史运行里可能还没包含子代理（或取消时未落库），
  // 两者混在一起会让“主 Agent / 子代理”两行对不上。
  const mainTokens = { input: 0, output: 0, cached: 0, reasoning: 0, hasUsage: false }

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
      const usage = data.usage && typeof data.usage === 'object' ? (data.usage as Record<string, unknown>) : null
      if (usage) {
        mainTokens.input += numberField(usage.inputTokens) ?? 0
        mainTokens.output += numberField(usage.outputTokens) ?? 0
        mainTokens.cached += numberField(usage.cachedInputTokens) ?? 0
        mainTokens.reasoning += numberField(usage.reasoningTokens) ?? 0
        mainTokens.hasUsage = true
      }
    }
    if (entry.type === 'context.compress') compressions += 1
    if (entry.type === 'subagent.start') subagent.calls += 1
    if (entry.type === 'subagent.finish') {
      subagent.finished += 1
      // 只管 depth=1：子代理的 usage 已经含它自己派生的子代理，再叠一层就重复计数了。
      if (data.depth === 1) {
        const usage = data.usage && typeof data.usage === 'object' ? (data.usage as Record<string, unknown>) : null
        if (usage) {
          subagent.input += numberField(usage.inputTokens) ?? 0
          subagent.output += numberField(usage.outputTokens) ?? 0
          subagent.cached += numberField(usage.cachedInputTokens) ?? 0
          subagent.reasoning += numberField(usage.reasoningTokens) ?? 0
          subagent.hasTokens = true
        }
      }
    }
    if (entry.type === 'subagent.model.response') {
      subagent.modelCalls += 1
      const ms = numberField(data.durationMs)
      if (ms !== null) subagent.modelMs += ms
    }
    if (entry.type === 'subagent.tool.result') {
      subagent.toolCalls += 1
      // run_subagent 自身的耗时就是整段子代理墙钟（已计入主 Agent 的工具耗时），不能在这里再算一遍。
      if (stringField(data.name) !== 'run_subagent') {
        const ms = numberField(data.durationMs)
        if (ms !== null) subagent.toolMs += ms
      }
    }
  }
  // 旧记录可能没有 subagent.start：退回用 finish 数，再退回 summary 上的计数（含嵌套）。
  if (subagent.calls === 0) subagent.calls = subagent.finished || (summary.subagentCount ?? 0)

  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  const byTypeMap = new Map<string, RunToolTypeStat>()
  for (const item of toolDurations) {
    const current = byTypeMap.get(item.name) ?? { name: item.name, count: 0, totalMs: 0 }
    current.count += 1
    current.totalMs += item.ms
    byTypeMap.set(item.name, current)
  }

  const usage = summary.usage
  // 日志里有逐次请求的 usage 就以它为准（主 Agent 自己），否则退回运行记录的总量。
  const tokens = mainTokens.hasUsage
    ? {
        input: mainTokens.input,
        output: mainTokens.output,
        cached: mainTokens.cached,
        reasoning: mainTokens.reasoning,
        cacheRate: mainTokens.input > 0 ? mainTokens.cached / mainTokens.input : 0,
      }
    : usage
      ? {
          input: usage.inputTokens,
          output: usage.outputTokens,
          cached: usage.cachedInputTokens ?? 0,
          reasoning: usage.reasoningTokens ?? 0,
          cacheRate: usage.inputTokens > 0 ? (usage.cachedInputTokens ?? 0) / usage.inputTokens : 0,
        }
      : null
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
    tokens,
    context: {
      tokens: summary.contextTokens ?? null,
      sent: summary.sentMessages ?? null,
      total: summary.totalMessages ?? null,
      compressions,
    },
    subagents:
      subagent.calls > 0
        ? {
            calls: subagent.calls,
            modelCalls: subagent.modelCalls,
            modelMs: subagent.modelMs,
            toolCalls: subagent.toolCalls,
            toolMs: subagent.toolMs,
            tokens: subagent.hasTokens ? { input: subagent.input, output: subagent.output, cached: subagent.cached, reasoning: subagent.reasoning } : null,
          }
        : null,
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
      `${t('localAgent.stats.tokens')}${stats.subagents ? ` (${t('localAgent.stats.mainAgent')})` : ''} ${t('localAgent.stats.input')} ${formatCompactCount(stats.tokens.input)} (${t('localAgent.stats.cached')} ${formatCompactCount(stats.tokens.cached)} · ${(stats.tokens.cacheRate * 100).toFixed(1)}%) · ${t('localAgent.stats.output')} ${formatCompactCount(stats.tokens.output)} · ${t('localAgent.stats.reasoning')} ${formatCompactCount(stats.tokens.reasoning)}`,
    )
  }
  if (stats.subagents) {
    const sub = stats.subagents
    const tokens = sub.tokens ? ` · ${t('localAgent.stats.tokens')} ${t('localAgent.stats.input')} ${formatCompactCount(sub.tokens.input)} · ${t('localAgent.stats.output')} ${formatCompactCount(sub.tokens.output)}` : ''
    lines.push(`${t('localAgent.stats.subagents')} ${sub.calls} · ${t('localAgent.stats.model')} ${sub.modelCalls} (${seconds(sub.modelMs)}) · ${t('localAgent.stats.tools')} ${sub.toolCalls} (${seconds(sub.toolMs)})${tokens}`)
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
