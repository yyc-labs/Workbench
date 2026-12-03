/**
 * 内置 Agent 对话可读的 skill 白名单。
 *
 * 只有这里列出的 id 才会进入系统提示词的技能目录，也才能被 read_skill 读取；
 * 技能正文统一来自随包的 skills/<id>/，不在 TypeScript 里保留第二份文案。
 * 名单与 skills/manifest.json 的条目由测试钉住（test/shared/agent-skills.test.mjs）。
 */
export const LOCAL_AGENT_SKILL_IDS = ['yscene', 'transcript-import', 'run-tasks'] as const

export type LocalAgentSkillId = (typeof LOCAL_AGENT_SKILL_IDS)[number]

export function isLocalAgentSkillId(value: string): value is LocalAgentSkillId {
  return (LOCAL_AGENT_SKILL_IDS as readonly string[]).includes(value)
}

export interface LocalAgentSkillCatalogEntry {
  id: LocalAgentSkillId
  /** 相对 skills 根的入口文件，如 'yscene/SKILL.md'。 */
  entry: string
  summary: { zh: string; en: string }
}
