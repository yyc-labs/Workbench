/**
 * Elicitation Host（docs/reference/agent-runtime-architecture.md §8.1 / §13.5）。
 *
 * 表单只接受能渲染的字段类型；必填缺失 / 非法值直接拒绝，可选项从结果剔除。
 * URL 模式必须显示来源与目标，由调用方打开，不自动提交。
 */
import type { AgentElicitationField, AgentElicitationRequest } from '../../../../shared/agentRuntime/types'

export type ElicitationAnswerValue = string | number | boolean

export type ElicitationResponse = { action: 'accept'; content: Record<string, ElicitationAnswerValue> } | { action: 'decline' } | { action: 'cancel' }

export interface HostElicitationDeps {
  openUrl?: (url: string) => Promise<boolean> | boolean
}

export interface ElicitationValidation {
  ok: boolean
  content?: Record<string, ElicitationAnswerValue>
  errors?: string[]
}

function validateField(field: AgentElicitationField, value: unknown): { ok: boolean; value?: ElicitationAnswerValue; error?: string } {
  if (value === undefined || value === null || value === '') {
    return field.required ? { ok: false, error: `Missing required field: ${field.name}` } : { ok: true }
  }
  if (field.type === 'enum') {
    const text = String(value)
    const allowed = field.options?.some((option) => option.value === text)
    return allowed ? { ok: true, value: text } : { ok: false, error: `Invalid option for ${field.name}` }
  }
  if (field.type === 'boolean') return { ok: true, value: value === true || value === 'true' }
  if (field.type === 'number') {
    const number = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(number) ? { ok: true, value: number } : { ok: false, error: `Invalid number for ${field.name}` }
  }
  return { ok: true, value: String(value) }
}

export function validateElicitationAnswers(request: AgentElicitationRequest, answers: Record<string, unknown>): ElicitationValidation {
  const content: Record<string, ElicitationAnswerValue> = {}
  const errors: string[] = []
  for (const field of request.fields) {
    const result = validateField(field, answers[field.name])
    if (!result.ok) {
      errors.push(result.error ?? `Invalid field: ${field.name}`)
      continue
    }
    if (result.value !== undefined) content[field.name] = result.value
  }
  return errors.length ? { ok: false, errors } : { ok: true, content }
}

export class HostElicitationService {
  constructor(private readonly deps: HostElicitationDeps = {}) {}

  async respond(request: AgentElicitationRequest, action: 'accept' | 'decline' | 'cancel', answers: Record<string, unknown> = {}): Promise<ElicitationResponse> {
    if (action === 'decline') return { action: 'decline' }
    if (action === 'cancel') return { action: 'cancel' }
    if (request.mode === 'url') {
      if (!request.url) throw new Error('Elicitation URL is missing')
      const opened = (await this.deps.openUrl?.(request.url)) ?? false
      if (!opened) return { action: 'cancel' }
      return { action: 'accept', content: {} }
    }
    const validation = validateElicitationAnswers(request, answers)
    if (!validation.ok) throw new Error(validation.errors?.join('; ') ?? 'Invalid elicitation answers')
    return { action: 'accept', content: validation.content ?? {} }
  }
}
