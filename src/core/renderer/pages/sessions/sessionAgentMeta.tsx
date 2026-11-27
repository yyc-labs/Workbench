import { Bot, Boxes, Sparkles, Terminal, type LucideIcon } from 'lucide-react'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'

const AGENT_ICONS: Record<string, LucideIcon> = {
  claude: Sparkles,
  codex: Terminal,
  codebuddy: Bot,
}

export function sessionAgentIcon(agent: string, providers?: readonly AgentHistoryProviderInfo[]): LucideIcon {
  const known = AGENT_ICONS[agent]
  if (known) return known
  if (providers?.some((provider) => provider.id === agent)) return Boxes
  return Bot
}
