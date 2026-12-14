import type { CliTranscriptMessage, CliTranscriptTool, ParsedCliLine } from '../../../shared/cliTranscript'
import { getCliAgentDescriptor, type AgentLineRule, type CliAgentDescriptor, type FieldPath } from './agentDescriptors'

export { registerCliAgentDescriptor } from './agentDescriptors'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/** 时间归一到毫秒：ISO 字符串走 Date.parse，数字直接取（CodeBuddy 用毫秒整数）。 */
function toMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return numeric
  }
  return 0
}

function readPath(obj: unknown, p: string): unknown {
  let cur: unknown = obj
  for (const seg of p.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

function getPath(obj: unknown, p?: FieldPath): unknown {
  if (!p) return undefined
  if (Array.isArray(p)) {
    for (const candidate of p) {
      const value = readPath(obj, candidate)
      if (value !== undefined && value !== null && value !== '') return value
    }
    return undefined
  }
  return readPath(obj, p)
}

function firstString(obj: unknown, paths: string[]): string {
  for (const p of paths) {
    const value = asString(readPath(obj, p))
    if (value) return value
  }
  return ''
}

function includesValue(value: unknown, expected: string | string[]): boolean {
  const list = Array.isArray(expected) ? expected : [expected]
  return list.includes(String(value))
}

function stringifyInput(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined
  // CodeBuddy 的 arguments 本身已是 JSON 字符串，直接用，避免二次转义。
  if (typeof input === 'string') return input.length > 2000 ? `${input.slice(0, 2000)}…` : input
  try {
    const json = JSON.stringify(input)
    return json.length > 2000 ? `${json.slice(0, 2000)}…` : json
  } catch {
    return undefined
  }
}

function extractResultText(content: unknown): string | undefined {
  if (typeof content === 'string') return content || undefined
  if (isObject(content)) return asString(content.text)
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      if (typeof block === 'string' && block) parts.push(block)
      else if (isObject(block)) {
        const text = asString(block.text)
        if (text) parts.push(text)
      }
    }
    return parts.join('\n') || undefined
  }
  return undefined
}

interface Extracted {
  textParts: string[]
  reasoning: string
  tool?: CliTranscriptTool
}

/** 按 descriptor 的块类型名，把 content 数组归一成文本/思考/工具。 */
function extractContent(raw: unknown, descriptor: CliAgentDescriptor): Extracted {
  const out: Extracted = { textParts: [], reasoning: '' }
  if (typeof raw === 'string') {
    if (raw) out.textParts.push(raw)
    return out
  }
  if (!Array.isArray(raw)) return out

  const embedded = descriptor.tools?.embedded
  for (const block of raw) {
    if (!isObject(block)) continue
    const blockType = asString(block.type)
    if (!blockType) continue
    const text = asString(block.text)

    if (descriptor.blocks.text.includes(blockType)) {
      if (text) out.textParts.push(text)
      continue
    }
    if (descriptor.blocks.reasoning?.includes(blockType)) {
      if (text) out.reasoning += text
      continue
    }
    if (descriptor.blocks.toolUse?.includes(blockType) && !out.tool) {
      out.tool = {
        callId: firstString(block, embedded?.callId ?? ['id']),
        name: asString(block[embedded?.name ?? 'name']) ?? 'tool',
        status: 'running',
        detail: stringifyInput(block[embedded?.detail ?? 'input']),
      }
      continue
    }
    if (descriptor.blocks.toolResult?.includes(blockType)) {
      const isError = embedded?.isError ? block[embedded.isError] === true : false
      const result = extractResultText(block[embedded?.result ?? 'content'])
      if (out.tool) {
        out.tool.status = isError ? 'failed' : 'success'
        out.tool.result = result
      } else {
        out.tool = {
          callId: firstString(block, ['tool_use_id', 'id']),
          name: 'tool',
          status: isError ? 'failed' : 'success',
          result,
        }
      }
      continue
    }
  }
  return out
}

/** 独立工具行（CodeBuddy function_call / function_call_result）。 */
function toolFromLine(line: Record<string, unknown>, rule: AgentLineRule, descriptor: CliAgentDescriptor): CliTranscriptTool | undefined {
  if (rule.tool === 'call' && descriptor.tools?.call) {
    const f = descriptor.tools.call
    return {
      callId: asString(getPath(line, f.callId)) ?? '',
      name: asString(getPath(line, f.name)) ?? 'tool',
      status: 'running',
      detail: stringifyInput(getPath(line, f.detail)),
    }
  }
  if (rule.tool === 'result' && descriptor.tools?.result) {
    const f = descriptor.tools.result
    const status = asString(getPath(line, f.status ?? ''))
    const failed = !!status && (f.errorStatuses?.includes(status) ?? false)
    return {
      callId: asString(getPath(line, f.callId)) ?? '',
      name: asString(getPath(line, f.name ?? '')) ?? 'tool',
      status: failed ? 'failed' : 'success',
      result: extractResultText(getPath(line, f.result)),
    }
  }
  return undefined
}

function resolveRole(line: Record<string, unknown>, rule: AgentLineRule, fallback: CliTranscriptMessage['role']): CliTranscriptMessage['role'] {
  const route = rule.roleAs
  if (route === 'user' || route === 'assistant' || route === 'tool') return route
  const from = route && typeof route === 'object' ? route.from : 'role'
  const value = asString(getPath(line, from))
  if (value === 'user' || value === 'assistant' || value === 'tool') return value
  return fallback
}

function matchesRule(line: Record<string, unknown>, rule: AgentLineRule): boolean {
  const topType = asString(line.type)
  if (!topType || !includesValue(topType, rule.type)) return false
  if (rule.role) {
    const roleFrom = rule.roleAs && typeof rule.roleAs === 'object' ? rule.roleAs.from : 'role'
    const role = asString(getPath(line, roleFrom))
    if (!role || !includesValue(role, rule.role)) return false
  }
  if (rule.nested) {
    const value = getPath(line, rule.nested.path)
    if (value === undefined || !includesValue(value, rule.nested.equals)) return false
  }
  return true
}

function buildMessage(line: Record<string, unknown>, descriptor: CliAgentDescriptor, rule: AgentLineRule, index: number, sessionCwd?: string): CliTranscriptMessage {
  const fields = { ...descriptor.fields, ...rule.fields }
  const sessionId = asString(getPath(line, fields.sessionId)) ?? ''
  let role = resolveRole(line, rule, 'assistant')
  const id = asString(getPath(line, fields.id)) ?? `${sessionId}:${index}`
  const cwd = asString(getPath(line, fields.cwd)) ?? (rule.useSessionCwd ? sessionCwd : undefined)
  const at = toMs(getPath(line, fields.at))

  const extracted = extractContent(getPath(line, rule.contentFrom ?? fields.content), descriptor)
  let reasoning = extracted.reasoning
  if (rule.reasoningFrom) {
    const extra = extractContent(getPath(line, rule.reasoningFrom), descriptor)
    const parts = [extra.reasoning, extra.textParts.join('\n')].filter(Boolean)
    if (parts.length) reasoning += (reasoning ? '\n' : '') + parts.join('\n')
  }

  const tool = rule.tool ? toolFromLine(line, rule, descriptor) : extracted.tool
  // 纯 tool_result 行（无正文）归为 tool 角色，和原有行为一致。
  if (role === 'user' && tool && extracted.textParts.length === 0) role = 'tool'

  return {
    id,
    role,
    content: extracted.textParts.join('\n'),
    at,
    reasoning: reasoning || undefined,
    tool,
    sessionId,
    cwd,
  }
}

/** 由 descriptor 驱动的单行解析；未命中任何规则（bookkeeping / 脏行）返回 null。 */
export function parseCliTranscriptLine(agentKind: string, rawLine: string, index: number, sessionCwd?: string): ParsedCliLine {
  if (!rawLine.trim()) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(rawLine)
  } catch {
    return null
  }
  if (!isObject(parsed)) return null
  const descriptor = getCliAgentDescriptor(agentKind)
  if (!descriptor) return null

  for (const rule of descriptor.rules) {
    if (!matchesRule(parsed, rule)) continue
    if (rule.emit === 'title') {
      const title = asString(getPath(parsed, rule.titleFrom ?? '')) ?? ''
      const sessionId = asString(getPath(parsed, rule.titleSessionFrom ?? descriptor.fields.sessionId ?? '')) ?? ''
      if (!title) return null
      return { kind: 'title', sessionId, title, titleIsCwd: rule.titleIsCwd }
    }
    return { kind: 'message', message: buildMessage(parsed, descriptor, rule, index, sessionCwd) }
  }
  return null
}

/** 文件名 → sessionId，规则同样由 descriptor 声明。 */
export function inferSessionIdFromFileName(agentKind: string, fileName: string): string {
  const base = fileName.replace(/\.jsonl$/, '')
  if (getCliAgentDescriptor(agentKind)?.sessionIdFromFileName === 'tail') {
    const parts = base.split('-')
    return parts[parts.length - 1] ?? base
  }
  return base
}
