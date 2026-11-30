import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { parseSkillManifest, SKILL_MANIFEST_FILE_NAME, type SkillManifest } from '../../shared/agentSkillManifest'
import { AGENT_SKILL_TARGETS, type AgentSkillTarget, findAgentSkillTarget } from '../../shared/agentSkillTargets'
import { CLI_ERROR_CODES } from '../../shared/yworkbenchContract'
import { UseCaseError } from '../useCaseError'
import { assertInstallAllowed, evaluateSkillState, type SkillInstallState } from './installer-state'
import { buildSkillFilePlan, compareInstalledFiles, type InstallTransactionResult, readLedger, runInstallTransaction } from './skill-store'

/**
 * install 用例（docs/todo/22 §6）：manifest 解析 → 目标解析（--agent auto §5.1）→
 * 状态机 → staging/journal 事务。fs 一律经注入的 EnvironmentAdapter / sourceEnvironment。
 */

export interface SkillCommandContext {
  /** Skill 文件源（yworkbench 包内置的 skills/，本进程文件系统）。 */
  sourceEnvironment: EnvironmentAdapter
  skillsRoot: string
  manifest: SkillManifest
}

export async function loadSkillContext(sourceEnvironment: EnvironmentAdapter, candidates: string[]): Promise<SkillCommandContext> {
  for (const root of candidates) {
    let raw: string | null = null
    try {
      raw = await sourceEnvironment.fs.readFile(`${root}/${SKILL_MANIFEST_FILE_NAME}`)
    } catch {
      raw = null
    }
    if (raw === null) continue
    const parsed = parseSkillManifest(raw)
    if (!parsed.ok) {
      throw new UseCaseError(CLI_ERROR_CODES.manifestCorrupt, 3, `skills manifest at ${root} is invalid: ${parsed.diagnostics.map((d) => `${d.path}: ${d.message}`).join('; ')}`, '检查 skills/manifest.json 是否随安装完整')
    }
    return { sourceEnvironment, skillsRoot: root, manifest: parsed.manifest }
  }
  throw new UseCaseError(CLI_ERROR_CODES.environmentUnavailable, 3, `no skills/manifest.json found in: ${candidates.join(', ')}`, '执行 npm install -g yworkbench 重装，或设置 YWORKBENCH_SKILLS_ROOT')
}

/** §5.1 `--agent auto`：显式 > 高置信运行标记 > 项目线索；多候选/零候选 → 不安装。 */
export async function resolveAgentTarget(input: { agent: string; environment: EnvironmentAdapter; projectRoot?: string; envVars?: Record<string, string | undefined> }): Promise<AgentSkillTarget> {
  const vars = input.envVars ?? process.env
  if (input.agent && input.agent !== 'auto') {
    const target = findAgentSkillTarget(input.agent)
    if (!target) throw new UseCaseError(CLI_ERROR_CODES.usageError, 2, `unknown agent: ${input.agent}`, `supported: ${AGENT_SKILL_TARGETS.map((entry) => entry.agent).join(', ')}`)
    if (!target.supported) throw new UseCaseError(CLI_ERROR_CODES.unsupportedAgent, 2, `agent "${input.agent}" has no verified skill directory; refusing to install`, '用 --agent 显式选择受支持的 Agent，或等该 Agent 转正')
    return target
  }

  if (vars.CLAUDECODE) {
    const claude = findAgentSkillTarget('claude')
    if (claude?.supported) return claude
  }

  const candidates: AgentSkillTarget[] = []
  const push = (agentId: string) => {
    const target = findAgentSkillTarget(agentId)
    if (target?.supported && !candidates.some((entry) => entry.agent === target.agent)) candidates.push(target)
  }
  if (input.projectRoot) {
    if (await input.environment.fs.exists(`${input.projectRoot}/.claude`)) push('claude')
    if (await input.environment.fs.exists(`${input.projectRoot}/.codex`)) push('codex')
  }
  // .agents/ 是通用 Skill 目录，不构成 Codex 指纹（§5.1），不作判定依据。

  if (candidates.length === 1) return candidates[0]
  throw new UseCaseError(
    CLI_ERROR_CODES.ambiguousAgent,
    2,
    candidates.length === 0 ? 'cannot determine which agent is calling; refusing to install' : 'multiple agent candidates detected; refusing to guess',
    '用 --agent 显式指定',
    candidates.map((entry) => entry.agent),
  )
}

export function skillTargetDirOf(target: AgentSkillTarget, scope: 'user' | 'project', homeDir: string, projectRoot: string): string {
  const posix = (p: string) => p.replace(/\\/g, '/')
  return scope === 'user' ? `${posix(homeDir)}/${target.userSkillDir}` : `${posix(projectRoot)}/${target.projectSkillDir}`
}

export interface InstallSkillInput {
  context: SkillCommandContext
  targetEnvironment: EnvironmentAdapter
  agent: string
  agentSkillDir: string
  skillId: string
  force?: boolean
  dryRun?: boolean
  appId: string
  appVersion: string
}

export interface InstallSkillOutput {
  skillId: string
  state: SkillInstallState
  noop: boolean
  result: InstallTransactionResult | null
}

export async function installSkill(input: InstallSkillInput): Promise<InstallSkillOutput> {
  const entry = input.context.manifest.skills.find((skill) => skill.id === input.skillId)
  if (!entry) throw new UseCaseError(CLI_ERROR_CODES.skillNotFound, 1, `skill "${input.skillId}" is not in the bundled manifest`, `available: ${input.context.manifest.skills.map((skill) => skill.id).join(', ')}`)
  if (entry.agents.length > 0 && !entry.agents.includes(input.agent)) {
    throw new UseCaseError(CLI_ERROR_CODES.unsupportedAgent, 2, `skill "${entry.id}" does not declare support for agent "${input.agent}"`, `declared agents: ${entry.agents.join(', ')}`)
  }

  const skillDir = `${input.agentSkillDir.replace(/[\\/]+$/, '')}/${entry.id}`
  const directoryExists = await input.targetEnvironment.fs.isDirectory(skillDir)
  const ledger = directoryExists ? await readLedger(input.targetEnvironment.fs, skillDir) : null
  const comparison = ledger ? await compareInstalledFiles(input.targetEnvironment.fs, skillDir, ledger) : null
  const evaluation = evaluateSkillState({ manifestEntry: entry, ledger, directoryExists, comparison })

  if (evaluation.state === 'installed' && !input.force) {
    return { skillId: entry.id, state: evaluation.state, noop: true, result: null }
  }
  if (evaluation.state === 'outdated') {
    throw new UseCaseError(CLI_ERROR_CODES.stateRejected, 1, `skill "${entry.id}" is outdated (installed ${ledger?.version ?? 'unknown'} < bundled ${entry.version})`, '用 yworkbench skill update')
  }
  assertInstallAllowed(evaluation.state, entry.id)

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
    keepBackup: false,
    dryRun: Boolean(input.dryRun),
  })
  return { skillId: entry.id, state: 'installed', noop: false, result }
}
