import { existsSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { toPosix } from '../../../infrastructure/environment/windows'

/**
 * 随包 skills 目录的候选路径。CLI、设置页「Agent 能力」与内置 Agent 共用同一份解析规则：
 * 环境变量覆盖 > 打包后的 resources/skills > 开发态的 appPath/skills。
 */
export function skillsRootCandidates(): string[] {
  const candidates: string[] = []
  const override = process.env.YWORKBENCH_SKILLS_ROOT
  if (override) candidates.push(toPosix(override))
  if (app.isPackaged) candidates.push(toPosix(path.join(process.resourcesPath, 'skills')))
  candidates.push(toPosix(path.join(app.getAppPath(), 'skills')))
  return Array.from(new Set(candidates))
}

/** 第一个真正含 manifest.json 的目录；都没有时返回 null（内置 Agent 因此不提供技能）。 */
export function resolveSkillsRoot(): string | null {
  for (const root of skillsRootCandidates()) {
    if (existsSync(path.join(root, 'manifest.json'))) return root
  }
  return null
}
