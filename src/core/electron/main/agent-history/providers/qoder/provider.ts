/**
 * Qoder CLI session providers (qodercli / qodercli-cn).
 *
 * Both CLIs persist Claude Code-shaped JSONL under ~/.qoder/projects and
 * ~/.qoder-cn/projects with the same dash-bucket encoding, so discovery and
 * parsing reuse the claude-style factory; only the id + home dir differ.
 * Resume follows the claude-family rule: both qoder CLIs expose
 * `-r, --resume [id]`, so both are `--help`-verified.
 */
import { type ClaudeStyleAgent, createClaudeStyleAgentHistoryProvider } from '../claude/provider'
import type { AgentHistoryProvider } from '../types'

const QODER_HOME_DIRS: Record<'qodercli' | 'qodercli-cn', string> = {
  qodercli: '.qoder',
  'qodercli-cn': '.qoder-cn',
}

export function createQoderAgentHistoryProvider(agent: Extract<ClaudeStyleAgent, 'qodercli' | 'qodercli-cn'>, deps: { getHomeDir: () => string }): AgentHistoryProvider {
  return createClaudeStyleAgentHistoryProvider(agent, QODER_HOME_DIRS[agent], deps)
}
