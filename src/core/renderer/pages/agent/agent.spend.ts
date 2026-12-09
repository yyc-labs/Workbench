import type { LocalAgentPricingCurrency, LocalAgentUsageLike } from '../../../shared/localAgent/pricing'
import { accumulateLocalAgentSpend, computeLocalAgentRunsSpend, createLocalAgentPricingResolver, createLocalAgentSpendEstimate, formatLocalAgentSpendEstimate, formatLocalAgentSpendPhases, type LocalAgentPricingResolver, type LocalAgentSpendEstimate, mergeLocalAgentSpend } from '../../../shared/localAgent/spend'
import type { LocalAgentJournalEntry, LocalAgentRunDetail } from '../../../shared/localAgent/types'

/** 金额数学全部在 shared/localAgent/spend：桌面与主进程（远程网关下发手机）不会算出两套数字。 */
export { computeLocalAgentRunsSpend as computeRunsSpend, createLocalAgentPricingResolver, formatLocalAgentSpendEstimate as formatSpendEstimate, formatLocalAgentSpendPhases as formatSpendPhases, type LocalAgentPricingResolver, type LocalAgentSpendEstimate }

function numberField(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function usageFrom(value: unknown): LocalAgentUsageLike | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const inputTokens = numberField(record.inputTokens)
  const outputTokens = numberField(record.outputTokens)
  if (inputTokens === null && outputTokens === null) return null
  return { inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0, cachedInputTokens: numberField(record.cachedInputTokens) ?? 0 }
}

/**
 * 一次运行的花费：优先按审计日志里每一次模型调用（带时间戳）折算，
 * 这样跨忙时/闲时分界的运行不会被一刀切成同一档；没有日志时退回运行累计用量 + 启动时间。
 */
export function computeRunSpend(detail: LocalAgentRunDetail, resolve: LocalAgentPricingResolver, currency: LocalAgentPricingCurrency): LocalAgentSpendEstimate {
  const summary = detail.summary
  const pricing = resolve(summary.modelId)
  let estimate = createLocalAgentSpendEstimate(currency)
  let journalCalls = 0
  for (const entry of (detail.journal ?? []) as LocalAgentJournalEntry[]) {
    const data = entry as Record<string, unknown>
    if (entry.type === 'model.response') {
      const usage = usageFrom(data.usage)
      if (!usage) continue
      journalCalls += 1
      estimate = accumulateLocalAgentSpend(estimate, usage, pricing, entry.ts || summary.startedAt)
      continue
    }
    // 子代理的逐次请求不落 usage，用量挂在 depth=1 的 finish 上（已含其派生层），按那一刻的时段折算。
    if (entry.type === 'subagent.finish' && data.depth === 1) {
      const usage = usageFrom(data.usage)
      if (!usage) continue
      estimate = accumulateLocalAgentSpend(estimate, usage, pricing, entry.ts || summary.startedAt)
    }
  }
  if (journalCalls > 0) return estimate
  if (!summary.usage) return estimate
  return accumulateLocalAgentSpend(estimate, { inputTokens: summary.usage.inputTokens, outputTokens: summary.usage.outputTokens, cachedInputTokens: summary.usage.cachedInputTokens }, pricing, summary.startedAt)
}

/** 当前会话（同一 thread 的全部轮次）的花费。 */
export function computeThreadSpend(turns: LocalAgentRunDetail[], resolve: LocalAgentPricingResolver, currency: LocalAgentPricingCurrency): LocalAgentSpendEstimate {
  let estimate = createLocalAgentSpendEstimate(currency)
  for (const turn of turns) estimate = mergeLocalAgentSpend(estimate, computeRunSpend(turn, resolve, currency))
  return estimate
}
