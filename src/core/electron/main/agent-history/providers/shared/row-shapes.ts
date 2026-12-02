/**
 * 行形态分组（fulltext 抽取与各 provider 共用）。
 * 同一形状的行白名单 / 附件规则由这些 agent 共用：新增一家同构会话源时，
 * 在这里加一项即可，不必再在 extract 里逐处补 `agent === '…'`。
 */
import type { AgentHistoryAgent } from '../../../../../shared/types/agentHistory'

/** Claude Code 形状：type='user'/'assistant'，正文在 message.content。 */
export const CLAUDE_STYLE_AGENTS: readonly AgentHistoryAgent[] = ['claude', 'qodercli', 'qodercli-cn']

/** CodeBuddy 形状：type='message'，正文在 content 的 input_text/output_text，附件为 image_blob_ref。 */
export const CODEBUDDY_STYLE_AGENTS: readonly AgentHistoryAgent[] = ['codebuddy', 'workbuddy']

export function isClaudeStyleAgent(agent: AgentHistoryAgent): boolean {
  return CLAUDE_STYLE_AGENTS.includes(agent)
}

/** Claude 形状的压缩摘要行：由模型生成却记在 `type='user'` 上，按用户渲染会把 AI 的话说成用户诉求。 */
export function isClaudeCompactSummaryRow(row: { isCompactSummary?: unknown }): boolean {
  return row.isCompactSummary === true
}

export function isCodebuddyStyleAgent(agent: AgentHistoryAgent): boolean {
  return CODEBUDDY_STYLE_AGENTS.includes(agent)
}

/** 各家 CLI 整段注入的包裹标签名（开标签可能带属性，如 `<system-reminder data-role=…>`）。 */
const SYSTEM_INJECTION_START = /^<(system-reminder|task-notification|environment_context|user_instructions|local-command-caveat)(?=[\s>])/i
/** 纯文本系统事件：`[SYSTEM NOTIFICATION - NOT USER INPUT] …` 这类不带标签的通知。 */
const SYSTEM_NOTIFICATION_PREFIX = '[system notification'

/**
 * 整条消息是否只是系统注入：以已知注入标签或 `[SYSTEM NOTIFICATION` 开头即归系统；
 * 但只要夹着 `<user_query>`（用户真实输入被包在同一行），就仍算用户消息。
 */
export function isSystemInjectedText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.toLowerCase().startsWith(SYSTEM_NOTIFICATION_PREFIX)) return true
  if (!SYSTEM_INJECTION_START.test(trimmed)) return false
  return !trimmed.includes('<user_query>')
}

/** 真人输入常被包在注入头后面（`<system-reminder>…</system-reminder>\n<user_query>…`）：标题只取 user_query 段。 */
export function extractUserQueryText(text: string): string {
  const matched = /<user_query>([\s\S]*?)<\/user_query>/.exec(text)
  return matched?.[1]?.trim() || text.trim()
}
