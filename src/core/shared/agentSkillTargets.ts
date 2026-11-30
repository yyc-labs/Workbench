import type { AgentHistoryAgent } from './types/agentHistory'

/**
 * Agent → Skill 目录映射（docs/todo/22 §5）。
 *
 * 与会话历史目录解耦：agent-history 记录的是会话文件住哪，这里是 Skill 加载目录，
 * 不允许从前者反推后者。agent id 与 AGENT_HISTORY_AGENTS 名单对齐（测试保证）。
 */
export interface AgentSkillTarget {
  agent: AgentHistoryAgent
  /** 相对 home 的用户级目录，如 '.claude/skills'。 */
  userSkillDir: string
  /** 相对项目根的项目级目录。 */
  projectSkillDir: string
  /** false → install 直接拒绝。 */
  supported: boolean
  confidence: 'verified' | 'provisional'
  /** verified 必须绑定证据；Agent 升级后可判证据过时。 */
  verification?: {
    method: 'official-doc' | 'integration-test'
    source?: string
    testedAt?: string
    testedVersion?: string
  }
}

export const AGENT_SKILL_TARGETS: readonly AgentSkillTarget[] = [
  {
    agent: 'claude',
    userSkillDir: '.claude/skills',
    projectSkillDir: '.claude/skills',
    supported: true,
    confidence: 'verified',
    verification: { method: 'official-doc', source: 'Claude Code 官方文档（Skills 章节）', testedAt: '2026-11-30' },
  },
  {
    agent: 'codex',
    userSkillDir: '.agents/skills',
    projectSkillDir: '.agents/skills',
    supported: true,
    confidence: 'verified',
    // Codex 从 CWD 向上扫描到仓库根，项目根解析直接影响发现结果（§4.5）。
    verification: { method: 'official-doc', source: 'https://developers.openai.com/codex/skills', testedAt: '2026-11-30' },
  },
  {
    agent: 'codebuddy',
    userSkillDir: '.codebuddy/skills',
    projectSkillDir: '.codebuddy/skills',
    supported: true,
    confidence: 'provisional',
  },
  {
    agent: 'workbuddy',
    userSkillDir: '.workbuddy/skills',
    projectSkillDir: '.workbuddy/skills',
    supported: true,
    confidence: 'provisional',
  },
  {
    agent: 'qodercli',
    userSkillDir: '.qoder/skills',
    projectSkillDir: '.qoder/skills',
    supported: true,
    confidence: 'provisional',
  },
  {
    agent: 'qodercli-cn',
    userSkillDir: '.qoder-cn/skills',
    projectSkillDir: '.qoder-cn/skills',
    supported: true,
    confidence: 'provisional',
  },
  {
    agent: 'grok',
    userSkillDir: '',
    projectSkillDir: '',
    supported: false,
    confidence: 'provisional',
  },
]

export function findAgentSkillTarget(agent: string): AgentSkillTarget | undefined {
  return AGENT_SKILL_TARGETS.find((target) => target.agent === agent)
}
