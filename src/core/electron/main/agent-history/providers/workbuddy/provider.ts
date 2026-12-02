/**
 * WorkBuddy provider — 仅桌面端的智能体（无命令行入口）。
 * Discovery/JSONL 与 codebuddy 同构（~/.workbuddy/projects/<bucket>/<uuid>.jsonl，
 * type='message' + input_text/output_text + image_blob_ref），差别在标题行：
 * WorkBuddy 用 type='ai-title' 的 aiTitle 字段，没有 codebuddy 的 summary 行。
 * 因为拉不起进程，capabilities.nativeResume 关、launch 显式置 null：
 * 会话只读 + 转交（手动加载）可用，续聊与自动拉起在主进程和界面两侧都不可用。
 */

import { type CodebuddyRow, createCodebuddyStyleAgentHistoryProvider } from '../codebuddy/provider'
import type { AgentHistoryProvider } from '../types'

// v3：跟随 codebuddy 形状工厂 v5（caveat / 纯文本通知也归系统卡）失效重解析。
export const WORKBUDDY_PARSER_VERSION = 3

export function createWorkbuddyAgentHistoryProvider(deps: { getHomeDir: () => string }): AgentHistoryProvider {
  return createCodebuddyStyleAgentHistoryProvider('workbuddy', '.workbuddy', {
    ...deps,
    nativeResume: false,
    launch: null,
    parserVersion: WORKBUDDY_PARSER_VERSION,
    titleOf: readWorkbuddyTitle,
  })
}

/** workbuddy：type='ai-title' 行的 aiTitle 字段。 */
function readWorkbuddyTitle(row: CodebuddyRow): string | null {
  if (row.type !== 'ai-title') return null
  const value = typeof row.aiTitle === 'string' ? row.aiTitle : null
  return value && value.trim() ? value.trim() : null
}
