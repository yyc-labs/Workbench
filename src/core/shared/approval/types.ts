/** 公共审批通道：任何需要用户确认的动作都经主进程统一广播给窗口并回收决定。 */
export type ApprovalSource = 'local-agent' | 'app-tool' | 'cli'

export type ApprovalKind = 'command' | 'question' | 'file-write' | 'browser-tab' | 'browser-download'

export interface ApprovalContext {
  projectId?: string
  runId?: string
  threadId?: string
  /** 统一会话归属（Agent Runtime）：手机的审批卡据此跳回对应会话。 */
  sessionRef?: { agentId: string; connectionId: string; projectId: string | null; sessionId: string }
  /** kind='file-write' 的操作类型：写入或删除，决定审批文案。 */
  fileOperation?: 'write' | 'delete'
  /** 删除无法备份（二进制/超大/链接）时为 true，提示不可撤销。 */
  permanent?: boolean
  /** 该审批由子 Agent 发起时的归属信息，界面据此标注来源。 */
  subagent?: { callId: string; goal: string; depth: number }
  /** kind='browser-tab'：Agent 想访问非本 scope 的标签页。 */
  browserTab?: { title: string; url: string; origin: string; owner: 'user' | 'agent' }
  /** 浏览器动作的风险分级（L0–L3），界面用于警示；页面脚本附带脚本正文供展开查看。 */
  browserAction?: { risk: 0 | 1 | 2 | 3; action?: 'steps' | 'evaluate' | 'inject-css'; steps?: number; script?: string; scriptChars?: number; origin?: string; reasons?: string[] }
  /** kind='browser-download'：Agent / 用户标签触发的下载落盘确认。 */
  browserDownload?: { owner: 'user' | 'agent'; filename: string; url: string; origin: string; bytes?: number; targetPath: string; remainingBytes: number }
}

export interface ApprovalQuestion {
  /** 展示给用户的问题文本。 */
  question: string
  /** 候选答案，至少两个。 */
  options: string[]
  /** 允许多选（复选）；默认单选。 */
  multiple?: boolean
}

export interface ApprovalRequest {
  id: string
  source: ApprovalSource
  kind: ApprovalKind
  /** 需要用户确认的命令/动作正文；kind='file-write' 时是目标绝对路径。 */
  command: string
  cwd: string
  timeoutSec: number
  createdAt: number
  /** 挂起期限（毫秒时间戳）：到点按拒绝收尾并广播 expired，独立于 timeoutSec（命令执行超时）。 */
  expiresAt?: number
  context?: ApprovalContext
  /** kind='question'：Agent 拿不准的取舍，一次可以问多题。 */
  questions?: ApprovalQuestion[]
  /** 危险级命令（rm、force push 等）：界面标红警示，且不允许「不再询问」。 */
  danger?: boolean
  /** 命令实际使用的 shell（pwsh / bash (WSL)），供审批卡标注执行环境。 */
  shell?: string
}

export interface ApprovalRequestInput {
  id?: string
  source: ApprovalSource
  kind: ApprovalKind
  command: string
  cwd: string
  timeoutSec: number
  /** 挂起期限（毫秒时间戳，例如 Date.now() + 600_000）：到点按拒绝收尾，不复用 timeoutSec。 */
  expiresAt?: number
  context?: ApprovalContext
  questions?: ApprovalQuestion[]
  shell?: string
}

export type ApprovalEvent = { kind: 'requested'; request: ApprovalRequest } | { kind: 'resolved'; id: string; approved: boolean; remember?: boolean; answers?: string[][]; supplement?: string /** 到期自动收尾（按拒绝）为 true，用于审计区分用户拒绝。 */; expired?: boolean }

/** 审批结果：remember 表示请求方可在当前运行内记住该命令，后续同命令不再询问。 */
export interface ApprovalDecision {
  approved: boolean
  remember: boolean
  /** kind='question'：按提问顺序逐题回填，每项是该题选中的原文（单选 1 条、多选多条）。 */
  answers?: string[][]
  /** kind='question'：用户额外补充的一句，不属于任何一题，单独交给 Agent。 */
  supplement?: string
}

export interface ApprovalRespondRequest {
  id: string
  approved: boolean
  /** 仅 local-agent 命令审批使用：本次运行内不再询问相同命令。 */
  remember?: boolean
  /** 仅 kind='question' 使用：按提问顺序逐题回填的选中原文。 */
  answers?: string[][]
  /** 仅 kind='question' 使用：不属于任何一题的补充说明，空白视为没有。 */
  supplement?: string
}

/** 演示用：只创建内存级审批请求，不执行任何命令。 */
export interface ApprovalDemoRequestInput {
  command: string
  cwd: string
  timeoutSec: number
  context?: ApprovalContext
}
