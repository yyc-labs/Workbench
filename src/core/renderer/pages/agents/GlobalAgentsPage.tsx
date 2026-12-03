import { AgentWorkspacePage } from '../agent/AgentWorkspacePage'

/** 跨项目 Agents 工作区入口：项目在页内选择，其余逻辑与项目页共用 AgentWorkspacePage。 */
export function GlobalAgentsPage() {
  return <AgentWorkspacePage mode="global" />
}
