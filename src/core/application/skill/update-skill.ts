import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { CLI_ERROR_CODES } from '../../shared/yworkbenchContract'
import { UseCaseError } from '../useCaseError'
import type { SkillCommandContext } from './install-skill'
import { assertUpdateAllowed, evaluateSkillState, type SkillInstallState } from './installer-state'
import { buildSkillFilePlan, compareInstalledFiles, type InstallTransactionResult, readLedger, runInstallTransaction } from './skill-store'

/**
 * update 用例（docs/todo/22 §6.3/§6.5）：只处理 outdated；modified 需 --force（旧目录整体
 * rename 为备份保留）；newer 绝不自动降级。不带 id 的批量动作由 cli 层在「选定的
 * agent × scope × env 组合」内逐个调用本用例。
 */

export interface UpdateSkillInput {
  context: SkillCommandContext
  targetEnvironment: EnvironmentAdapter
  agentSkillDir: string
  skillId: string
  force?: boolean
  dryRun?: boolean
  appId: string
  appVersion: string
}

export interface UpdateSkillOutput {
  skillId: string
  state: SkillInstallState
  noop: boolean
  result: InstallTransactionResult | null
}

export async function updateSkill(input: UpdateSkillInput): Promise<UpdateSkillOutput> {
  const entry = input.context.manifest.skills.find((skill) => skill.id === input.skillId)
  if (!entry) throw new UseCaseError(CLI_ERROR_CODES.skillNotFound, 1, `skill "${input.skillId}" is not in the bundled manifest`)

  const skillDir = `${input.agentSkillDir.replace(/[\\/]+$/, '')}/${entry.id}`
  const directoryExists = await input.targetEnvironment.fs.isDirectory(skillDir)
  const ledger = directoryExists ? await readLedger(input.targetEnvironment.fs, skillDir) : null
  const comparison = ledger ? await compareInstalledFiles(input.targetEnvironment.fs, skillDir, ledger) : null
  const evaluation = evaluateSkillState({ manifestEntry: entry, ledger, directoryExists, comparison })

  if (evaluation.state === 'not_installed' || evaluation.state === 'foreign') {
    return { skillId: entry.id, state: evaluation.state, noop: true, result: null }
  }
  assertUpdateAllowed(evaluation.state, entry.id, Boolean(input.force))
  if (evaluation.state === 'installed') {
    return { skillId: entry.id, state: evaluation.state, noop: true, result: null }
  }

  const files = await buildSkillFilePlan(input.context.sourceEnvironment.fs, input.context.skillsRoot, entry)
  const now = new Date().toISOString()
  const result = await runInstallTransaction({
    targetFs: input.targetEnvironment.fs,
    agentSkillDir: input.agentSkillDir,
    skillId: entry.id,
    files,
    ledger: {
      skillId: entry.id,
      version: entry.version,
      appId: input.appId,
      state: 'installed',
      sourceVersion: input.appVersion,
      installedAt: ledger?.installedAt ?? now,
      updatedAt: now,
      files: files.map((file) => ({ path: file.rel, sha256: file.sha256, bytes: file.bytes })),
      retained: [],
    },
    keepBackup: evaluation.state === 'modified',
    dryRun: Boolean(input.dryRun),
  })
  return { skillId: entry.id, state: 'installed', noop: false, result }
}
