import runTaskSkillEn from '../../../../../skills/run-tasks/SKILL.md?raw'
import runTaskSkillZh from '../../../../../skills/run-tasks/SKILL.zh.md?raw'

export type RunTaskSkillPromptLocale = 'en-US' | 'zh-CN'

/**
 * 运行任务技能提示词：与内置 Agent 的 read_skill('run-tasks') 读取同一份
 * skills/run-tasks/SKILL*.md，不再在 TypeScript 里维护第二份文案。
 */
export function buildRunTaskSkillPrompt(locale: RunTaskSkillPromptLocale): string {
  return locale === 'zh-CN' ? runTaskSkillZh : runTaskSkillEn
}
