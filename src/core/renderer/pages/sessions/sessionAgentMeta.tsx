import { AppWindow, Bot, Boxes, Sparkles, Terminal, type LucideIcon } from 'lucide-react'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'

const AGENT_ICONS: Record<string, LucideIcon> = {
  claude: Sparkles,
  codex: Terminal,
  codebuddy: Bot,
  // 仅桌面端、没有终端入口的智能体用窗口图标，和终端系区分开。
  workbuddy: AppWindow,
}

export function sessionAgentIcon(agent: string, providers?: readonly AgentHistoryProviderInfo[]): LucideIcon {
  const known = AGENT_ICONS[agent]
  if (known) return known
  if (providers?.some((provider) => provider.id === agent)) return Boxes
  return Bot
}
