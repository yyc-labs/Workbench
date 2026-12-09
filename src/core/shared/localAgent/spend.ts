import { addLocalAgentCost, computeLocalAgentUsageCost, EMPTY_LOCAL_AGENT_COST_SUM, formatLocalAgentCost, type LocalAgentModelPricing, type LocalAgentPricingCurrency, type LocalAgentUsageLike, localAgentCostCurrencySymbol } from './pricing'
import type { LocalAgentConfig, LocalAgentRunSummary } from './types'

/**
 * 花费汇总：主进程（远程网关把金额下发给手机）与渲染层（桌面统计弹窗、消费卡片）共用这一份数学，
 * 避免两边各算一套算出不同数字。逐次调用的时间戳折算在渲染层做（只有那里有审计日志），这里只吃用量。
 */
export type LocalAgentPricingResolver = (modelId: string) => LocalAgentModelPricing | undefined

export function createLocalAgentPricingResolver(config: LocalAgentConfig | null | undefined): LocalAgentPricingResolver {
  return (modelId: string) => config?.models.find((model) => model.id === modelId)?.pricing
}

/**
 * 花费估算：金额只有一种币种（由界面语言/客户端语言决定），
 * 另有「该币种没配价因而没算钱」的调用与 token 量，界面据此提示口径。
 */
export interface LocalAgentSpendEstimate {
  currency: LocalAgentPricingCurrency
  amount: number
  peakAmount: number
  offPeakAmount: number
  /** 有单价、已计入金额的模型调用次数。 */
  pricedCalls: number
  /** 没有该币种单价、只统计了 token 的调用次数。 */
  unpricedCalls: number
  /** 未计价的 token 量（输入 / 输出），提示「还有多少用量没算钱」。 */
  unpricedInputTokens: number
  unpricedOutputTokens: number
}

export function createLocalAgentSpendEstimate(currency: LocalAgentPricingCurrency): LocalAgentSpendEstimate {
  return { currency, ...EMPTY_LOCAL_AGENT_COST_SUM, pricedCalls: 0, unpricedCalls: 0, unpricedInputTokens: 0, unpricedOutputTokens: 0 }
}

/** 单次用量计入估算：有该币种单价就算钱，没有就只攒 token，绝不按 0 元记一笔。 */
export function accumulateLocalAgentSpend(estimate: LocalAgentSpendEstimate, usage: LocalAgentUsageLike, pricing: LocalAgentModelPricing | undefined, at: number): LocalAgentSpendEstimate {
  const sum = pricing ? computeLocalAgentUsageCost(usage, pricing, at, estimate.currency) : null
  if (!sum) {
    return {
      ...estimate,
      unpricedCalls: estimate.unpricedCalls + 1,
      unpricedInputTokens: estimate.unpricedInputTokens + Math.max(0, usage.inputTokens),
      unpricedOutputTokens: estimate.unpricedOutputTokens + Math.max(0, usage.outputTokens),
    }
  }
  const total = addLocalAgentCost(estimate, sum)
  return { ...estimate, ...total, pricedCalls: estimate.pricedCalls + 1 }
}

export function mergeLocalAgentSpend(base: LocalAgentSpendEstimate, next: LocalAgentSpendEstimate): LocalAgentSpendEstimate {
  const total = addLocalAgentCost(base, next)
  return {
    ...base,
    ...total,
    pricedCalls: base.pricedCalls + next.pricedCalls,
    unpricedCalls: base.unpricedCalls + next.unpricedCalls,
    unpricedInputTokens: base.unpricedInputTokens + next.unpricedInputTokens,
    unpricedOutputTokens: base.unpricedOutputTokens + next.unpricedOutputTokens,
  }
}

/**
 * 按运行摘要汇总花费（主进程只有摘要，没有逐次调用时间戳，整轮按开始时刻的时段折算）。
 * 没有用量的轮次（排队中/失败）不产生金额。
 */
export function computeLocalAgentRunsSpend(summaries: readonly LocalAgentRunSummary[], resolve: LocalAgentPricingResolver, currency: LocalAgentPricingCurrency): LocalAgentSpendEstimate {
  let estimate = createLocalAgentSpendEstimate(currency)
  for (const summary of summaries) {
    const usage = summary.usage
    if (!usage) continue
    estimate = mergeLocalAgentSpend(estimate, accumulateLocalAgentSpend(createLocalAgentSpendEstimate(currency), { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cachedInputTokens }, resolve(summary.modelId), summary.startedAt))
  }
  return estimate
}

/** 金额展示：一次调用都没算上钱时给空串，由界面决定要不要提示「未配置价格」。 */
export function formatLocalAgentSpendEstimate(estimate: LocalAgentSpendEstimate): string {
  if (estimate.pricedCalls === 0 && estimate.amount === 0) return ''
  return formatLocalAgentCost(estimate.amount, estimate.currency)
}

/** 忙时/闲时各花了多少（只有配了闲时价才有意义）。 */
export function formatLocalAgentSpendPhases(estimate: LocalAgentSpendEstimate): string {
  if (estimate.peakAmount <= 0 && estimate.offPeakAmount <= 0) return ''
  const symbol = localAgentCostCurrencySymbol(estimate.currency)
  return `${symbol}${estimate.peakAmount.toFixed(4)} / ${symbol}${estimate.offPeakAmount.toFixed(4)}`
}
