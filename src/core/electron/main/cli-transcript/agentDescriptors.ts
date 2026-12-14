/**
 * CLI Agent transcript 的声明式描述。
 *
 * 解析引擎（cliTranscriptParser）完全由 descriptor 驱动：新增一种 Agent
 * 只需在此登记一份描述——说明行怎么匹配、字段从哪取、内容块叫什么名字，
 * 不需要往解析引擎里加 switch 分支。
 */

/** 点号路径；数组表示候选路径，取第一个非空值。 */
export type FieldPath = string | string[]

export interface AgentFieldPaths {
  id?: FieldPath
  sessionId?: FieldPath
  cwd?: FieldPath
  at: FieldPath
  /** 正文来源（字符串或块数组） */
  content?: FieldPath
}

/** 内容块类型名 → 统一语义。各家只是名字不同。 */
export interface AgentBlockTypes {
  text: string[]
  reasoning?: string[]
  toolUse?: string[]
  toolResult?: string[]
}

export interface AgentToolFields {
  /** 嵌在 content 块里的工具字段（Claude / Codex） */
  embedded?: {
    callId: string[]
    name: string
    detail: string
    result?: string
    /** 布尔字段，true 表示失败（Claude 的 is_error） */
    isError?: string
  }
  /** 独立工具调用行（CodeBuddy 的 function_call） */
  call?: { callId: FieldPath; name: FieldPath; detail: FieldPath }
  /** 独立工具结果行（CodeBuddy 的 function_call_result） */
  result?: {
    callId: FieldPath
    name?: FieldPath
    status?: FieldPath
    /** status 命中这些值即失败 */
    errorStatuses?: string[]
    result: FieldPath
  }
}

export interface AgentLineRule {
  /** 顶层 type 匹配 */
  type: string | string[]
  /** role 匹配；role 的取值路径见 roleAs.from，缺省为顶层 role */
  role?: string | string[]
  /** 嵌套字段精确匹配，如 Codex 的 payload.type === 'message' */
  nested?: { path: FieldPath; equals: string | string[] }
  emit: 'message' | 'title'
  /** 固定角色，或从字段取 */
  roleAs?: 'user' | 'assistant' | 'tool' | { from: FieldPath }
  contentFrom?: FieldPath
  reasoningFrom?: FieldPath
  /** 该行是独立工具调用 / 结果行 */
  tool?: 'call' | 'result'
  /** emit=title 时标题与会话 id 的来源 */
  titleFrom?: FieldPath
  titleSessionFrom?: FieldPath
  /** true 表示 title 实际是会话 cwd（Codex session_meta），否则是真标题 */
  titleIsCwd?: boolean
  /** 字段路径覆盖（仅该规则生效） */
  fields?: Partial<AgentFieldPaths>
  /** cwd 缺失时用会话级 cwd 回填（Codex） */
  useSessionCwd?: boolean
}

export interface CliAgentDescriptor {
  /** 不限制在内置 union：新增 Agent 只需登记 descriptor。 */
  kind: string
  fields: AgentFieldPaths
  blocks: AgentBlockTypes
  tools?: AgentToolFields
  rules: AgentLineRule[]
  /** 文件名 → sessionId：'tail' 取最后一段（Codex rollout），缺省去扩展名 */
  sessionIdFromFileName?: 'basename' | 'tail'
}

// ── Claude Code ──────────────────────────────────────────────
const claudeCode: CliAgentDescriptor = {
  kind: 'claude-code',
  fields: { id: 'uuid', sessionId: 'sessionId', cwd: 'cwd', at: 'timestamp', content: 'message.content' },
  blocks: { text: ['text'], reasoning: ['thinking'], toolUse: ['tool_use'], toolResult: ['tool_result'] },
  tools: {
    embedded: { callId: ['id', 'tool_use_id'], name: 'name', detail: 'input', result: 'content', isError: 'is_error' },
  },
  rules: [{ type: ['user', 'assistant'], emit: 'message', roleAs: { from: 'type' } }],
}

// ── CodeBuddy ────────────────────────────────────────────────
const codeBuddy: CliAgentDescriptor = {
  kind: 'codebuddy',
  fields: { id: 'id', sessionId: 'sessionId', cwd: 'cwd', at: 'timestamp', content: 'content' },
  blocks: {
    text: ['input_text', 'output_text'],
    reasoning: ['thinking', 'reasoning_text'],
    toolUse: ['tool_use'],
    toolResult: ['tool_result'],
  },
  tools: {
    embedded: { callId: ['id', 'tool_use_id'], name: 'name', detail: 'input', result: 'content', isError: 'is_error' },
    call: { callId: 'callId', name: 'name', detail: 'arguments' },
    result: {
      callId: 'callId',
      name: 'name',
      status: 'status',
      errorStatuses: ['failed', 'error', 'cancelled'],
      result: 'output',
    },
  },
  rules: [
    { type: 'message', role: ['user', 'assistant'], emit: 'message' },
    { type: 'reasoning', emit: 'message', roleAs: 'assistant', reasoningFrom: 'rawContent' },
    { type: 'function_call', emit: 'message', roleAs: 'tool', tool: 'call' },
    { type: 'function_call_result', emit: 'message', roleAs: 'tool', tool: 'result' },
    { type: 'ai-title', emit: 'title', titleFrom: 'aiTitle', titleSessionFrom: 'sessionId' },
    { type: 'custom-title', emit: 'title', titleFrom: 'customTitle', titleSessionFrom: 'sessionId' },
  ],
}

// ── Codex ────────────────────────────────────────────────────
const codex: CliAgentDescriptor = {
  kind: 'codex',
  fields: {
    id: 'payload.id',
    sessionId: ['payload.session_id', 'payload.sessionId'],
    cwd: 'payload.cwd',
    at: 'timestamp',
    content: 'payload.content',
  },
  blocks: {
    text: ['input_text', 'output_text'],
    reasoning: ['thinking'],
    toolUse: ['function_call'],
    toolResult: ['function_call_output'],
  },
  tools: { embedded: { callId: ['id', 'call_id'], name: 'name', detail: 'arguments', result: 'output' } },
  sessionIdFromFileName: 'tail',
  rules: [
    { type: 'session_meta', emit: 'title', titleFrom: 'payload.cwd', titleSessionFrom: 'payload.session_id', titleIsCwd: true },
    {
      type: 'response_item',
      nested: { path: 'payload.type', equals: 'message' },
      role: ['user', 'assistant'],
      emit: 'message',
      roleAs: { from: 'payload.role' },
      useSessionCwd: true,
    },
  ],
}

const REGISTRY = new Map<string, CliAgentDescriptor>([
  ['claude-code', claudeCode],
  ['codebuddy', codeBuddy],
  ['codex', codex],
])

export function getCliAgentDescriptor(kind: string): CliAgentDescriptor | undefined {
  return REGISTRY.get(kind)
}

/** 扩展点：新增 Agent 只需登记一份描述，解析引擎无需改动。 */
export function registerCliAgentDescriptor(descriptor: CliAgentDescriptor): void {
  REGISTRY.set(descriptor.kind, descriptor)
}
