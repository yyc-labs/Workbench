/**
 * 执行计划（`update_plan` 工具）的展示模型。
 *
 * 规则和桌面 `latestLocalAgentPlan` 一致：一个会话里以最后一次发布过的计划为准，
 * 中间那些快照只是过程记录。手机不缓存计划本体，只从会话消息里现算，
 * 这样离线回放缓存正文时计划也照样在。
 */

export type PlanItemStatus = 'pending' | 'in_progress' | 'done'

export type PlanItem = { content: string; status: PlanItemStatus }

/** 只关心「工具消息 + 结构化计划」这两个字段，其余正文与展示无关。 */
type PlanSourceMessage = {
  role: string
  tool?: { name?: string; plan?: PlanItem[] | null } | null
}

export function isPlanItemStatus(value: unknown): value is PlanItemStatus {
  return value === 'pending' || value === 'in_progress' || value === 'done'
}

/** 取会话里最后一次发布的计划；没有（或计划为空）按没有处理。 */
export function latestPlan(messages: PlanSourceMessage[]): PlanItem[] | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role !== 'tool') continue
    if (message.tool?.name !== 'update_plan') continue
    const plan = message.tool.plan
    if (Array.isArray(plan) && plan.length > 0) return plan
  }
  return null
}

export type PlanProgress = {
  done: number
  total: number
  /** 当前这一步：优先进行中的那条，否则第一条待办。 */
  current: PlanItem | null
  allDone: boolean
  /** 0–100，用于进度条宽度。 */
  percent: number
}

export function planProgress(plan: PlanItem[]): PlanProgress {
  const total = plan.length
  const done = plan.filter((item) => item.status === 'done').length
  const current = plan.find((item) => item.status === 'in_progress') ?? plan.find((item) => item.status === 'pending') ?? null
  return {
    done,
    total,
    current,
    allDone: total > 0 && done === total,
    percent: total > 0 ? Math.round((done / total) * 100) : 0,
  }
}
