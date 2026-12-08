import { BrowserPanel } from '../../components/browser-panel/BrowserPanel'

/**
 * Agent 页右 rail 的「浏览器」tab：浏览器本体直接内嵌在这里。
 *
 * 与主窗口的 Ctrl+B 面板共用同一批原生 WebContentsView 与 store，但 Agent 页没有
 * 悬浮/收起整个面板的概念——打开浏览器 tab 就是打开浏览器，切走 tab 即离开；
 * 标签条按「用户 / 各项目」分组呈现，点击分组药丸就地展开/收起该组标签页。
 */
export function AgentBrowserRail({ projectId, threadId }: { projectId: string; threadId?: string | null }) {
  // 左缘让 4px：浏览器原生视图不再贴着 rail 分隔线，悬浮/拖宽时那条高亮线有呼吸空间。
  return (
    <div className="flex h-full min-h-0 w-full pl-1">
      <BrowserPanel embedded projectId={projectId} agentThreadId={threadId ?? null} />
    </div>
  )
}
