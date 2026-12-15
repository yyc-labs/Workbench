/**
 * Host 请求的连接作用域：ACP 的 fs / terminal 请求由 Agent 发起，携带的 sessionId 可能
 * 尚未登记在本机 SessionManager（或 CodeBuddy 等 Agent 只给会话上下文 id）。
 * 兜底必须落在「发起请求的 ACP 连接」所属项目与 cwd 上，禁止回落到任意项目列表。
 */
export interface HostRequestScope {
  projectId?: string | null
  /** 连接级 / 会话级 cwd（AcpConnection.cwdForSession）。 */
  cwd?: string
}
