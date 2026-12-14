/**
 * 各 CLI Agent 会话转录的统一化契约。
 *
 * 数据来源：Agent 自己写在磁盘上的 transcript（不碰网络/凭证）：
 * - Claude Code:  ~/.claude/projects/<编码cwd>/<uuid>.jsonl
 * - CodeBuddy:    ~/.codebuddy/projects/<编码cwd>/<id>.jsonl
 * - Codex:        ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
 *
 * 这是 main / remote-protocol / mobile 三侧共享的最小结构，形状对齐
 * packages/agent-ui 的 AgentUiMessage，让手机端可直接复用卡片渲染。
 */

export type CliAgentKind = 'claude-code' | 'codebuddy' | 'codex'

/** 统一后的单条消息：text → content，thinking → reasoning，tool_use/tool_result → tool。 */
export interface CliTranscriptMessage {
  /** Agent 原始行 id（uuid / id / message.id），缺失时用 `${sessionId}:${index}`。 */
  id: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  /** 纯文本内容（多个 text 块拼接）。 */
  content: string
  /** 毫秒时间戳（各家用 ISO 字符串或毫秒整数，统一到此）。 */
  at: number
  /** 思考块拼接（仅 assistant）。 */
  reasoning?: string
  /** 工具调用/结果（一条记录最多一个主工具，多个时取第一个并保留其余到 content）。 */
  tool?: CliTranscriptTool
  sessionId: string
  /** 由 cwd 反查得到，查不到为 undefined（调用方归"未知项目"）。 */
  projectId?: string
  cwd?: string
}

export interface CliTranscriptTool {
  callId: string
  name: string
  status: 'running' | 'success' | 'failed'
  /** 工具输入参数序列化摘要。 */
  detail?: string
  /** 工具结果内容（tool_result）。 */
  result?: string
}

/** 一条会话的索引项。 */
export interface CliTranscriptSession {
  sessionId: string
  agentKind: CliAgentKind
  projectId?: string
  cwd?: string
  /** 会话标题：优先 summary/custom-title，否则取首条 user 文本截断。 */
  title: string
  firstAt: number
  lastActivityAt: number
  messageCount: number
  /** Hook（SessionStart）追踪到的"当前活跃会话"。 */
  isCurrent?: boolean
}

/** 监听根配置：一家 Agent 一个 root。 */
export interface CliTranscriptRoot {
  kind: CliAgentKind
  /** 绝对路径（~ 由配置层展开）。 */
  path: string
  /** 文件匹配模式（相对 root 的 glob 简化为后缀判断）。 */
  filePattern?: string
}

export const DEFAULT_CLI_TRANSCRIPT_ROOTS: CliTranscriptRoot[] = [
  { kind: 'claude-code', path: '~/.claude/projects', filePattern: '.jsonl' },
  { kind: 'codebuddy', path: '~/.codebuddy/projects', filePattern: '.jsonl' },
  { kind: 'codex', path: '~/.codex/sessions', filePattern: '.jsonl' },
]

/** 单条记录解析结果：null 表示非对话行（bookkeeping），应跳过。 */
export type ParsedCliLine = ({ kind: 'message'; message: CliTranscriptMessage } | { kind: 'title'; sessionId: string; title: string /** true 表示该 title 实为会话 cwd（Codex session_meta） */; titleIsCwd?: boolean }) | null
