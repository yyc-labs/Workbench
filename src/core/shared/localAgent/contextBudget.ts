import { DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW } from './types'

/** 1 token 粗略按 4 个字符折算（中文更低，取保守上限）。 */
const CHARS_PER_TOKEN = 4

/** 预留三成给输出与上游格式开销，避免贴着窗口上限发请求。 */
const BUDGET_RATIO = 0.7

/** 绝对上限：窗口被误填成千万级时，单次请求的字符数仍受此约束。 */
const MAX_BUDGET_CHARS = 4_000_000

export interface LocalAgentContextBudget {
  /** 计量条分母与自动压缩阈值使用的可用 token 上限。 */
  usableTokens: number
  /** 循环侧裁剪请求体的字符上限。 */
  maxChars: number
}

/**
 * 名义窗口之外，循环真正生效的上限只能有一个来源：主进程裁剪、压缩阈值、界面计量条都从这里派生，
 * 否则三者会各说各话（界面显示 4% 而实际已贴边）。
 */
export function resolveLocalAgentContextBudget(contextWindow: number | undefined): LocalAgentContextBudget {
  const window = Math.max(1, Math.trunc(contextWindow && contextWindow > 0 ? contextWindow : DEFAULT_LOCAL_AGENT_CONTEXT_WINDOW))
  return {
    usableTokens: Math.floor(window * BUDGET_RATIO),
    maxChars: Math.min(Math.floor(window * CHARS_PER_TOKEN * BUDGET_RATIO), MAX_BUDGET_CHARS),
  }
}
