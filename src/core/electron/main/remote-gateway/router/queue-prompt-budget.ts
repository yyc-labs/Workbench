/** 与 `steerRun` 的文本上限一致：更长的 prompt 插不进当前这一轮，下发了也用不上。 */
export const QUEUE_PROMPT_MAX_CHARS = 8_000
/**
 * 单帧 64KB 的预算：队列条数没有上限，几条长 prompt 就能把信封撑爆（整条响应会被
 * `PAYLOAD_TOO_LARGE` 打回，手机连队列都看不到）。超出预算的条目只给标题，
 * 手机据此自然不显示「立即发送」——列表本身仍然完整。
 */
export const QUEUE_PROMPT_BUDGET_CHARS = 12_000

/**
 * 给队列项下发 prompt 时按「单条上限 + 总计预算」裁剪。
 * 只做减量：能下发的 prompt 原样保留，裁掉的条目其余字段一个不动。
 */
export function applyQueuePromptBudget<T extends { prompt?: string }>(items: readonly T[], options?: { maxChars?: number; budgetChars?: number }): T[] {
  const maxChars = options?.maxChars ?? QUEUE_PROMPT_MAX_CHARS
  let remaining = options?.budgetChars ?? QUEUE_PROMPT_BUDGET_CHARS
  return items.map((item) => {
    const prompt = typeof item.prompt === 'string' ? item.prompt : ''
    if (!prompt) return item
    if (prompt.length <= maxChars && prompt.length <= remaining) {
      remaining -= prompt.length
      return item
    }
    const { prompt: _dropped, ...rest } = item
    return rest as T
  })
}
