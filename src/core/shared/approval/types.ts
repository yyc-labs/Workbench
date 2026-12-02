/** 公共审批通道：任何需要用户确认的动作都经主进程统一广播给窗口并回收决定。 */
export type ApprovalSource = 'local-agent' | 'app-tool' | 'cli'

export type ApprovalKind = 'command'

export interface ApprovalContext {
  projectId?: string
  runId?: string
  threadId?: string
}

export interface ApprovalRequest {
  id: string
  source: ApprovalSource
  kind: ApprovalKind
  /** 需要用户确认的命令/动作正文。 */
  command: string
  cwd: string
  timeoutSec: number
  createdAt: number
  context?: ApprovalContext
}

export interface ApprovalRequestInput {
  id?: string
  source: ApprovalSource
  kind: ApprovalKind
  command: string
  cwd: string
  timeoutSec: number
  context?: ApprovalContext
}

export type ApprovalEvent = { kind: 'requested'; request: ApprovalRequest } | { kind: 'resolved'; id: string; approved: boolean; remember?: boolean }

/** 审批结果：remember 表示请求方可在当前运行内记住该命令，后续同命令不再询问。 */
export interface ApprovalDecision {
  approved: boolean
  remember: boolean
}

export interface ApprovalRespondRequest {
  id: string
  approved: boolean
  /** 仅 local-agent 命令审批使用：本次运行内不再询问相同命令。 */
  remember?: boolean
}

/** 演示用：只创建内存级审批请求，不执行任何命令。 */
export interface ApprovalDemoRequestInput {
  command: string
  cwd: string
  timeoutSec: number
  context?: ApprovalContext
}
