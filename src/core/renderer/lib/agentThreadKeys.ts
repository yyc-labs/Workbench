/**
 * 渲染层会话 / 待发送队列的复合 key。
 *
 * 统一会话模型用 `AgentSessionRef` 做身份，但本窗口的「查看中会话」「待发送队列」「未读计数」
 * 都必须能跨窗口/持久化复用一条扁平 key，因此仍以 `projectId:threadId` 为口径。
 */
export function agentThreadKey(projectId: string, threadId: string): string {
  return `${projectId}:${threadId}`
}

/** 输入框待发送队列与线程共用同一个 key，页面层不用再拼一次。 */
export const agentPendingKey = agentThreadKey

/**
 * 会话目录分页的 scope key：全局「最近对话」与各项目行分别翻页，游标必须隔离。
 * 存进 store 的 agentRuntimeSessionsCursors，按 scope 读写，互不覆盖。
 */
export const GLOBAL_SESSION_SCOPE = 'global'
export function projectSessionScope(projectId: string): string {
  return `project:${projectId}`
}
