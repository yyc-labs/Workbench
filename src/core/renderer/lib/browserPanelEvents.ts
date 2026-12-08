/**
 * Agent 页没有悬浮面板：Ctrl+B / 各处「打开浏览器」统一落到右栏的浏览器 tab。
 * 事件由 AgentWorkspacePage 接收：展开右栏并切到 browser tab。
 */
export const AGENT_RAIL_OPEN_BROWSER_EVENT = 'app:agent-rail-open-browser'

export function openBrowserInAgentRail(): void {
  window.dispatchEvent(new Event(AGENT_RAIL_OPEN_BROWSER_EVENT))
}
