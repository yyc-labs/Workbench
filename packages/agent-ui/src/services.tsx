import { createContext, type ReactNode, useContext } from 'react'
import type { AgentUiToolInfo } from './types'

export type AgentUiTranslate = (key: string, params?: Record<string, string | number>) => string

export type AgentUiImagePreview = { src: string; name: string }

/**
 * 宿主注入：共享组件不直接依赖 i18n、electronAPI 或桌面弹窗。
 * 不提供的能力对应入口隐藏（例如移动端暂无子 Agent 轨迹回看）。
 */
export type AgentUiServices = {
  t: AgentUiTranslate
  loadImageDataUrl?: (path: string) => Promise<string>
  openImagePreview?: (preview: AgentUiImagePreview) => void
  renderSubagentTrace?: (transcriptPath: string, active: boolean) => ReactNode
  /** 运行内核 shell 面板的快捷入口；不提供时隐藏「查看 Shell」。 */
  onOpenShellRail?: () => void
  /** 外部 Agent 工具卡的写入备份区（G7）；不提供时隐藏。 */
  renderToolBackups?: (tool: AgentUiToolInfo) => ReactNode
}

const fallback: AgentUiServices = { t: (key) => key }

const AgentUiContext = createContext<AgentUiServices>(fallback)

export function AgentUiProvider({ services, children }: { services: AgentUiServices; children: ReactNode }) {
  return <AgentUiContext.Provider value={services}>{children}</AgentUiContext.Provider>
}

export function useAgentUi(): AgentUiServices {
  return useContext(AgentUiContext)
}
