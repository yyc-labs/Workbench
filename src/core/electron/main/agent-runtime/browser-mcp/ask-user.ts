/**
 * ask_user MCP 工具：questions 参数解析 + 审批回答格式化（纯逻辑，便于单测）。
 *
 * 某些 ACP Agent（实测 CodeBuddy 2.191.x）在 ACP 模式下不发 elicitation/create，
 * Workbench 经内置 MCP 注入 ask_user 工具。调用时走统一审批通道的 kind='question'，
 * 复用 native agent 同款的一题一题提问卡，再把用户回答格式化回传给 Agent。
 */
import type { ApprovalDecision, ApprovalQuestion } from '../../../../shared/approval/types'

/** 校验并从 MCP 工具参数里解析 questions；与 local agent 的 ask_user 参数一致。 */
export function parseAskUserQuestions(args: Record<string, unknown>): ApprovalQuestion[] {
  const raw = args.questions
  if (!Array.isArray(raw)) return []
  const result: ApprovalQuestion[] = []
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const question = typeof record.question === 'string' ? record.question.trim() : ''
    const options = Array.isArray(record.options) ? record.options.filter((value): value is string => typeof value === 'string' && value.length > 0).slice(0, 6) : []
    if (!question || options.length < 2) continue
    result.push({ question, options, ...(record.multiple === true ? { multiple: true } : {}) })
  }
  return result.slice(0, 5)
}

/** 把审批决定格式化为 Agent 可读文本；每题一行「问题 → 选中的选项」，附用户的补充说明。 */
export function formatAskUserDecision(questions: ApprovalQuestion[], decision: ApprovalDecision | null): { text: string; isError: boolean } {
  if (!decision || !decision.approved) return { text: 'User skipped the questions.', isError: false }
  const lines = questions.map((item, index) => {
    const answers = decision.answers?.[index] ?? []
    return `${item.question} → ${answers.length > 0 ? answers.join('、') : '(no answer)'}`
  })
  const supplement = decision.supplement?.trim() ?? ''
  if (supplement) lines.push(`补充：${supplement}`)
  return { text: lines.join('\n'), isError: false }
}
