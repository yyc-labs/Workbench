import { useParams } from 'react-router-dom'
import { AgentWorkspacePage } from './AgentWorkspacePage'

/** 项目内 Agent 页入口：项目由路由固定，其余逻辑全部在共享的 AgentWorkspacePage。 */
export function AgentPage() {
  const { projectId } = useParams<{ projectId: string }>()
  return <AgentWorkspacePage mode="project" projectId={projectId ?? ''} />
}
