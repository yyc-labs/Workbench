import { ProjectRootError, resolveProjectRoot } from '../../application/project/resolve-project-root'
import { installSkill, loadSkillContext, resolveAgentTarget, skillTargetDirOf } from '../../application/skill/install-skill'
import { evaluateSkillState, SkillStateRejectedError } from '../../application/skill/installer-state'
import { compareInstalledFiles, readLedger } from '../../application/skill/skill-store'
import { cleanupSkill, evaluateSkillStatus, type SkillStatusEntry, uninstallSkill } from '../../application/skill/uninstall-skill'
import { updateSkill } from '../../application/skill/update-skill'
import { UseCaseError } from '../../application/useCaseError'
import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { AGENT_SKILL_TARGETS } from '../../shared/agentSkillTargets'
import { CLI_ERROR_CODES, CLI_EXIT, type CliErrorCode } from '../../shared/yworkbenchContract'
import { skillsRootCandidates } from '../env'
import { type CliContext, cliVersion, usageError } from '../output'

/**
 * `yworkbench skill …`（docs/todo/22 §6.5）。动作类命令必须先解析出唯一
 * agent × scope × env 组合（§5.1 歧义规则），否则退出码 2；
 * status 不带筛选时展示全矩阵只读视图。
 */

const APP_ID = 'com.yaoyuchen.yyc'

interface TargetFlags {
  agent: string
  scope: 'user' | 'project'
  project?: string
}

function parseTargetFlags(ctx: CliContext, args: string[], defaultScope: 'user' | 'project'): TargetFlags {
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(name)
    return index >= 0 ? args[index + 1] : undefined
  }
  const scope = flag('--scope') ?? defaultScope
  if (scope !== 'user' && scope !== 'project') usageError(ctx, 'skill', `invalid --scope: ${scope}`, 'user | project')
  return { agent: flag('--agent') ?? 'auto', scope, project: flag('--project') }
}

async function resolveSkillLocation(ctx: CliContext, command: string, environment: EnvironmentAdapter, flags: TargetFlags, projectRootCache: { current?: string | null } = {}) {
  let projectRoot: string | null = null
  if (flags.scope === 'project' || flags.project || flags.agent === 'auto') {
    try {
      if (projectRootCache.current !== undefined) projectRoot = projectRootCache.current
      else {
        projectRoot = await resolveProjectRoot({ environment, explicitPath: flags.project }).catch((error) => {
          if (error instanceof ProjectRootError && flags.scope !== 'project') return null
          throw error
        })
        projectRootCache.current = projectRoot
      }
    } catch (error) {
      if (error instanceof ProjectRootError) ctx.fail({ code: error.code as CliErrorCode, exitCode: CLI_EXIT.usage, message: error.message, hint: error.hint }, command)
      throw error
    }
  }
  let target
  try {
    target = await resolveAgentTarget({ agent: flags.agent, environment, projectRoot: projectRoot ?? undefined })
  } catch (error) {
    if (error instanceof UseCaseError) ctx.fail({ code: error.code as CliErrorCode, exitCode: error.exitCode, message: error.message, hint: error.hint, candidates: error.candidates }, command)
    throw error
  }
  const home = await environment.homeDir()
  const agentSkillDir = skillTargetDirOf(target, flags.scope, home, projectRoot ?? '')
  return { target, agentSkillDir, projectRoot }
}

export async function runSkill(ctx: CliContext, environment: EnvironmentAdapter, local: EnvironmentAdapter, args: string[]): Promise<never> {
  const [sub, ...rest] = args
  // Skill 文件源永远是本进程文件系统（Workbench 安装目录），目标才跟 --env 走。
  const context = await loadSkillContext(local, skillsRootCandidates(process.argv[1] ?? '.', process.cwd())).catch((error: unknown) => {
    if (error instanceof UseCaseError) ctx.fail({ code: error.code as CliErrorCode, exitCode: error.exitCode, message: error.message, hint: error.hint }, `skill ${sub ?? ''}`.trim())
    throw error
  })
  // 带值 flag 的参数不能混进位置参数（否则 `--agent claude` 的 claude 会被当成 skill id）。
  const valueFlags = new Set(['--agent', '--scope', '--project'])
  const positional: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg.startsWith('--')) {
      if (valueFlags.has(arg)) i++
      continue
    }
    positional.push(arg)
  }

  switch (sub) {
    case 'list': {
      const skills = context.manifest.skills.map((skill) => ({ id: skill.id, version: skill.version, summary: skill.summary, agents: skill.agents }))
      ctx.result('skill list', { data: { skills } })
      if (!ctx.json) for (const skill of skills) ctx.human(`${skill.id}@${skill.version}  ${skill.summary.zh}`)
      process.exit(CLI_EXIT.ok)
      break
    }
    case 'show': {
      const skill = context.manifest.skills.find((entry) => entry.id === positional[0])
      if (!skill) ctx.fail({ code: CLI_ERROR_CODES.skillNotFound, exitCode: CLI_EXIT.business, message: `skill not found: ${positional[0] ?? '(none)'}` }, 'skill show')
      ctx.result('skill show', { data: { skill } })
      if (!ctx.json) ctx.human(JSON.stringify(skill, null, 2))
      process.exit(CLI_EXIT.ok)
      break
    }
    case 'status': {
      const flags = parseTargetFlags(ctx, rest, 'user')
      const entries: SkillStatusEntry[] = []
      if (rest.includes('--agent') || rest.includes('--scope') || rest.includes('--project')) {
        const location = await resolveSkillLocation(ctx, 'skill status', environment, flags)
        entries.push(...(await evaluateSkillStatus(context, environment, location.agentSkillDir, positional[0])))
      } else {
        for (const target of AGENT_SKILL_TARGETS.filter((entry) => entry.supported)) {
          const home = await environment.homeDir()
          entries.push(...(await evaluateSkillStatus(context, environment, skillTargetDirOf(target, 'user', home, ''), positional[0])))
        }
      }
      ctx.result('skill status', { data: { env: environment.id, entries } })
      if (!ctx.json) for (const entry of entries) ctx.human(`${entry.skillId}  ${entry.state}${entry.installedVersion ? ` (${entry.installedVersion} → ${entry.manifestVersion ?? 'n/a'})` : ''}  ${entry.agentSkillDir}`)
      process.exit(CLI_EXIT.ok)
      break
    }
    case 'install': {
      const flags = parseTargetFlags(ctx, rest, 'user')
      const location = await resolveSkillLocation(ctx, 'skill install', environment, flags)
      if (!positional[0]) usageError(ctx, 'skill install', 'skill id is required', 'yworkbench skill install <id> [--agent …] [--scope …]')
      const output = await guard(ctx, 'skill install', () =>
        installSkill({ context, targetEnvironment: environment, agent: location.target.agent, agentSkillDir: location.agentSkillDir, skillId: positional[0], force: rest.includes('--force'), dryRun: rest.includes('--dry-run'), appId: APP_ID, appVersion: cliVersion() }),
      )
      ctx.result('skill install', { data: { skillId: output.skillId, state: output.state, noop: output.noop, dryRun: rest.includes('--dry-run'), targetDir: output.result?.targetDir ?? '', notices: output.result?.recoveryNotices ?? [] } })
      if (!ctx.json) ctx.human(output.noop ? `${output.skillId}: already installed (no-op)` : `installed ${output.skillId} → ${output.result?.targetDir}`)
      process.exit(CLI_EXIT.ok)
      break
    }
    case 'update': {
      const flags = parseTargetFlags(ctx, rest, 'user')
      const location = await resolveSkillLocation(ctx, 'skill update', environment, flags)
      // 不带 id = 只更新该组合内全部 outdated；不隐式扩散、不碰 newer/modified（§6.5）。
      const statuses = await evaluateSkillStatus(context, environment, location.agentSkillDir, positional[0])
      const actionable = positional[0] ? statuses : statuses.filter((status) => status.state === 'outdated')
      const outcomes = []
      let exit: number = CLI_EXIT.ok
      for (const status of actionable) {
        try {
          outcomes.push(await updateSkill({ context, targetEnvironment: environment, agentSkillDir: location.agentSkillDir, skillId: status.skillId, force: rest.includes('--force'), dryRun: rest.includes('--dry-run'), appId: APP_ID, appVersion: cliVersion() }))
        } catch (error) {
          if (error instanceof SkillStateRejectedError) {
            if (!positional[0]) {
              ctx.warn(`warning: skipped ${status.skillId}: ${error.reason}`)
              exit = Math.max(exit, CLI_EXIT.business)
              continue
            }
            ctx.fail({ code: CLI_ERROR_CODES.stateRejected, exitCode: CLI_EXIT.business, message: error.message, hint: 'yworkbench skill diff 查看差异；modified 可 --force' }, 'skill update')
          }
          if (error instanceof UseCaseError) ctx.fail({ code: error.code as CliErrorCode, exitCode: error.exitCode, message: error.message, hint: error.hint }, 'skill update')
          throw error
        }
      }
      const updated = outcomes.filter((outcome) => !outcome.noop)
      ctx.result('skill update', { data: { env: environment.id, results: outcomes.map((outcome) => ({ skillId: outcome.skillId, state: outcome.state, noop: outcome.noop })) } })
      if (!ctx.json) ctx.human(updated.length === 0 ? 'nothing to update' : updated.map((outcome) => `updated ${outcome.skillId}`).join('\n'))
      process.exit(exit)
      break
    }
    case 'uninstall': {
      const flags = parseTargetFlags(ctx, rest, 'user')
      const location = await resolveSkillLocation(ctx, 'skill uninstall', environment, flags)
      if (!positional[0]) usageError(ctx, 'skill uninstall', 'skill id is required')
      const result = await guard(ctx, 'skill uninstall', () => uninstallSkill({ context, targetEnvironment: environment, agentSkillDir: location.agentSkillDir, skillId: positional[0] }))
      ctx.result('skill uninstall', { data: { skillId: positional[0], ...result } })
      if (!ctx.json) ctx.human(result.state === 'not_installed' ? `removed ${positional[0]}` : `${positional[0]}: ${result.retained.length} file(s) retained → partial_uninstall (run skill cleanup)`)
      process.exit(CLI_EXIT.ok)
      break
    }
    case 'cleanup': {
      const flags = parseTargetFlags(ctx, rest, 'user')
      const location = await resolveSkillLocation(ctx, 'skill cleanup', environment, flags)
      if (!positional[0]) usageError(ctx, 'skill cleanup', 'skill id is required')
      const cleaned = await guard(ctx, 'skill cleanup', () => cleanupSkill({ context, targetEnvironment: environment, agentSkillDir: location.agentSkillDir, skillId: positional[0] }))
      ctx.result('skill cleanup', { data: { skillId: positional[0], cleaned } })
      if (!ctx.json) ctx.human(`cleaned ${cleaned.length} retained file(s)`)
      process.exit(CLI_EXIT.ok)
      break
    }
    case 'diff': {
      const flags = parseTargetFlags(ctx, rest, 'user')
      const location = await resolveSkillLocation(ctx, 'skill diff', environment, flags)
      if (!positional[0]) usageError(ctx, 'skill diff', 'skill id is required')
      const skillDir = `${location.agentSkillDir.replace(/[\\/]+$/, '')}/${positional[0]}`
      const ledger = await readLedger(environment.fs, skillDir)
      const entry = context.manifest.skills.find((skill) => skill.id === positional[0]) ?? null
      const comparison = await compareInstalledFiles(environment.fs, skillDir, ledger)
      const evaluation = evaluateSkillState({ manifestEntry: entry, ledger, directoryExists: Boolean(ledger) || comparison !== null, comparison })
      ctx.result('skill diff', { data: { skillId: positional[0], state: evaluation.state, ...comparison } })
      if (!ctx.json) {
        ctx.human(`state: ${evaluation.state}`)
        for (const path of comparison?.changed ?? []) ctx.human(`  changed  ${path}`)
        for (const path of comparison?.missing ?? []) ctx.human(`  missing  ${path}`)
        for (const path of comparison?.extra ?? []) ctx.human(`  extra    ${path}`)
      }
      process.exit(evaluation.state === 'modified' ? CLI_EXIT.business : CLI_EXIT.ok)
      break
    }
    default:
      usageError(ctx, 'skill', `unknown skill subcommand: ${sub ?? '(none)'}`, 'list | show | status | install | update | uninstall | diff | cleanup')
  }
  process.exit(CLI_EXIT.usage)
}

async function guard<T>(ctx: CliContext, command: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof SkillStateRejectedError) ctx.fail({ code: CLI_ERROR_CODES.stateRejected, exitCode: CLI_EXIT.business, message: error.message, hint: '先处理状态：yworkbench skill diff / cleanup，或 --force（update 专用）' }, command)
    if (error instanceof UseCaseError) ctx.fail({ code: error.code as CliErrorCode, exitCode: error.exitCode, message: error.message, hint: error.hint }, command)
    if (error instanceof ProjectRootError) ctx.fail({ code: error.code as CliErrorCode, exitCode: CLI_EXIT.usage, message: error.message, hint: error.hint }, command)
    ctx.fail({ code: CLI_ERROR_CODES.internalError, exitCode: CLI_EXIT.environment, message: error instanceof Error ? error.message : String(error) }, command)
  }
}
