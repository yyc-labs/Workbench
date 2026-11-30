import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { CLI_ERROR_CODES } from '../../shared/yworkbenchContract'
import { UseCaseError } from '../useCaseError'
import type { SkillCommandContext } from './install-skill'
import { evaluateSkillState, type SkillInstallState } from './installer-state'
import { compareInstalledFiles, readLedger, runCleanup, runUninstall } from './skill-store'

/** uninstall / cleanup / status / diff 用例（docs/todo/22 §6.3–§6.5）。 */

export interface SkillStatusEntry {
  skillId: string
  state: SkillInstallState
  installedVersion: string | null
  manifestVersion: string | null
  detail: { changed: string[]; missing: string[]; extra: string[] } | null
  agentSkillDir: string
}

export async function evaluateSkillStatus(context: SkillCommandContext, targetEnvironment: EnvironmentAdapter, agentSkillDir: string, skillId?: string): Promise<SkillStatusEntry[]> {
  const entries = skillId ? context.manifest.skills.filter((skill) => skill.id === skillId) : context.manifest.skills
  const results: SkillStatusEntry[] = []
  const seenIds = new Set(entries.map((entry) => entry.id))

  for (const entry of entries) {
    const dir = `${agentSkillDir.replace(/[\\/]+$/, '')}/${entry.id}`
    const exists = await targetEnvironment.fs.isDirectory(dir)
    const ledger = exists ? await readLedger(targetEnvironment.fs, dir) : null
    const comparison = ledger ? await compareInstalledFiles(targetEnvironment.fs, dir, ledger) : null
    const evaluation = evaluateSkillState({ manifestEntry: entry, ledger, directoryExists: exists, comparison })
    results.push({ skillId: entry.id, state: evaluation.state, installedVersion: ledger?.version ?? null, manifestVersion: entry.version, detail: evaluation.detail, agentSkillDir })
  }

  // manifest 已删但 ledger 还在 → orphaned（§6.3），从目录扫出来。
  if (!skillId) {
    try {
      const dirs = await targetEnvironment.fs.listDir(agentSkillDir)
      for (const dir of dirs) {
        if (dir.kind !== 'dir' || dir.name.startsWith('.') || seenIds.has(dir.name)) continue
        const path = `${agentSkillDir.replace(/[\\/]+$/, '')}/${dir.name}`
        const ledger = await readLedger(targetEnvironment.fs, path)
        if (ledger) {
          const evaluation = evaluateSkillState({ manifestEntry: null, ledger, directoryExists: true, comparison: null })
          results.push({ skillId: dir.name, state: evaluation.state, installedVersion: ledger.version, manifestVersion: null, detail: null, agentSkillDir })
        }
      }
    } catch {
      // agent 目录不存在：没有已安装内容。
    }
  }
  return results
}

export interface UninstallSkillInput {
  context: SkillCommandContext
  targetEnvironment: EnvironmentAdapter
  agentSkillDir: string
  skillId: string
}

export async function uninstallSkill(input: UninstallSkillInput): Promise<{ removed: string[]; retained: string[]; state: 'not_installed' | 'partial_uninstall' }> {
  const dir = `${input.agentSkillDir.replace(/[\\/]+$/, '')}/${input.skillId}`
  const ledger = await readLedger(input.targetEnvironment.fs, dir)
  if (!ledger) {
    const exists = await input.targetEnvironment.fs.isDirectory(dir)
    throw new UseCaseError(CLI_ERROR_CODES.stateRejected, 1, exists ? `skill directory "${input.skillId}" has no yworkbench ledger (foreign)` : `skill "${input.skillId}" is not installed`, exists ? 'foreign 目录不代删，请手工处理' : undefined)
  }
  return runUninstall(input.targetEnvironment.fs, dir, ledger)
}

export async function cleanupSkill(input: UninstallSkillInput): Promise<string[]> {
  const dir = `${input.agentSkillDir.replace(/[\\/]+$/, '')}/${input.skillId}`
  const ledger = await readLedger(input.targetEnvironment.fs, dir)
  if (!ledger || ledger.state !== 'partial_uninstall') {
    throw new UseCaseError(CLI_ERROR_CODES.stateRejected, 1, `skill "${input.skillId}" is not in partial_uninstall state`, 'cleanup 只处理残留清单，其余状态无需清理')
  }
  return runCleanup(input.targetEnvironment.fs, dir, ledger)
}
