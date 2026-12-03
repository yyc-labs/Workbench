import type { LocalAgentErrorCode } from '../../../shared/localAgent/types'

/**
 * 实验期失败/异常收录：每个会话一个追加文件
 * `threads/<projectId>/<threadId>/diagnostics.jsonl`，用于事后排查。
 * 记录失败本身绝不能反向阻断运行，调用方统一 catch。
 */
export type LocalAgentDiagnosticKind = 'tool-failed' | 'tool-exception' | 'tool-rejected' | 'model-retry' | 'model-fallback' | 'model-error' | 'run-failed' | 'run-stalled' | 'checkpoint-failed' | 'persist-failed' | 'bad-transition'

export interface LocalAgentDiagnosticEntry {
  kind: LocalAgentDiagnosticKind
  severity: 'error' | 'warn'
  message: string
  projectPath?: string
  step?: number
  tool?: string
  callId?: string
  code?: string
  /** 完整工具参数：实验期按用户选择保留，不脱敏（可能包含文件内容）。 */
  args?: unknown
  target?: string
  /** 工具执行耗时；不含审批等待。 */
  durationMs?: number
  retryAttempts?: number
  errorCode?: LocalAgentErrorCode
  stack?: string
  extra?: Record<string, unknown>
}

export interface LocalAgentDiagnosticRecord extends LocalAgentDiagnosticEntry {
  at: number
  runId: string
  threadId: string
  projectId: string
}

/** 工具参数按原样解析；解析失败时保留原始文本（解析失败本身就是排查线索）。 */
export function diagnosticArgs(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return raw
  }
}
