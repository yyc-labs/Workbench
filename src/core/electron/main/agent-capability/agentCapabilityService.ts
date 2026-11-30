import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { installSkill, loadSkillContext, type SkillCommandContext, skillTargetDirOf } from '../../../application/skill/install-skill'
import { evaluateSkillStatus } from '../../../application/skill/uninstall-skill'
import { updateSkill } from '../../../application/skill/update-skill'
import { UseCaseError } from '../../../application/useCaseError'
import type { EnvironmentAdapter } from '../../../infrastructure/environment/environment'
import { EnvironmentError } from '../../../infrastructure/environment/environment'
import { createWindowsEnvironment, toPosix } from '../../../infrastructure/environment/windows'
import { createWslEnvironment, listWslDistros, toWslPath } from '../../../infrastructure/environment/wsl'
import type { AgentCapabilityActionRequest, AgentCapabilityActionResult, AgentCapabilityCliPackageInfo, AgentCapabilityEnvOption, AgentCapabilityMatrixRequest, AgentCapabilityMatrixResult, AgentCapabilityScope, AgentCapabilitySkillDocRequest, AgentCapabilitySkillDocResult } from '../../../shared/agentCapability/types'
import { toAgentCapabilitySkillRow } from '../../../shared/agentCapability/types'
import { AGENT_SKILL_TARGETS, findAgentSkillTarget } from '../../../shared/agentSkillTargets'

/**
 * 「Agent 能力」主进程服务（docs/todo/22 §11）：只装配 application 用例并注入
 * EnvironmentAdapter，renderer 不复制任何文件操作逻辑。与 CLI 共享同一事务实现。
 * 终端入口有两条：公共 npm 包，或本应用随包的离线安装包（resources/yworkbench）。
 */

const APP_ID = 'com.yaoyuchen.yyc'

/** 随包 CLI 安装目录：打包后在 resources/yworkbench，开发态在仓库 out/yworkbench。 */
function cliPackageDir(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'yworkbench') : path.join(app.getAppPath(), 'out', 'yworkbench')
}

function skillsRootCandidates(): string[] {
  const candidates: string[] = []
  const override = process.env.YWORKBENCH_SKILLS_ROOT
  if (override) candidates.push(toPosix(override))
  if (app.isPackaged) candidates.push(toPosix(path.join(process.resourcesPath, 'skills')))
  candidates.push(toPosix(path.join(app.getAppPath(), 'skills')))
  return Array.from(new Set(candidates))
}

async function resolveEnvironment(envId: string): Promise<EnvironmentAdapter> {
  const normalized = (envId || 'windows').trim()
  if (normalized === 'windows') return createWindowsEnvironment()
  const wslMatch = /^wsl:(.+)$/.exec(normalized)
  if (!wslMatch) throw new EnvironmentError(`unknown environment: ${envId}`, 'windows 或 wsl:<distro>')
  return createWslEnvironment(String(wslMatch[1]))
}

function toEnvironmentPath(environment: EnvironmentAdapter, inputPath: string): string {
  if (environment.id.startsWith('wsl:') && /^[A-Za-z]:[\\/]/.test(inputPath)) return toWslPath(inputPath)
  return toPosix(inputPath)
}

async function loadContext(): Promise<SkillCommandContext> {
  return loadSkillContext(createWindowsEnvironment(), skillsRootCandidates())
}

/** UseCaseError/EnvironmentError → renderer 可读文案（message + hint 合并进 Error.message）。 */
function rewrapError(error: unknown): never {
  if (error instanceof UseCaseError) throw new Error(error.hint ? `${error.message}（${error.hint}）` : error.message)
  if (error instanceof EnvironmentError) throw new Error(error.hint ? `${error.message}（${error.hint}）` : error.message)
  throw error instanceof Error ? error : new Error(String(error))
}

export const agentCapabilityService = {
  /** 面板「离线安装」行：随包 CLI 安装目录是否完整，以及可直接粘贴的安装命令。 */
  getCliPackageInfo(): AgentCapabilityCliPackageInfo {
    const dir = cliPackageDir()
    const command = `npm install -g "${dir}"`
    let pkg: { version?: string; bin?: string | Record<string, string> }
    try {
      pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))
    } catch {
      return { ready: false, version: null, dir, command, missing: 'yworkbench/package.json' }
    }
    const binEntry = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.yworkbench
    if (!binEntry) return { ready: false, version: pkg.version ?? null, dir, command, missing: 'bin' }
    if (!existsSync(path.join(dir, binEntry))) return { ready: false, version: pkg.version ?? null, dir, command, missing: binEntry }
    return { ready: true, version: pkg.version ?? null, dir, command }
  },

  async listEnvs(): Promise<AgentCapabilityEnvOption[]> {
    const envs: AgentCapabilityEnvOption[] = [{ id: 'windows', label: 'Windows' }]
    try {
      for (const distro of await listWslDistros()) {
        envs.push({ id: `wsl:${distro}`, label: `WSL · ${distro}` })
      }
    } catch {
      // 无 WSL 或 wsl.exe 不可用：只列 Windows。
    }
    return envs
  },

  async getMatrix(request: AgentCapabilityMatrixRequest): Promise<AgentCapabilityMatrixResult> {
    try {
      const environment = await resolveEnvironment(request.envId)
      const context = await loadContext()
      const home = await environment.homeDir()
      const scope: AgentCapabilityScope = request.scope === 'project' ? 'project' : 'user'
      let projectRoot: string | null = null
      if (scope === 'project') {
        if (!request.projectPath) throw new Error('项目范围需要先选择一个项目')
        projectRoot = toEnvironmentPath(environment, request.projectPath)
      }
      const targets = AGENT_SKILL_TARGETS.filter((target) => target.supported).map((target) => ({ target, dir: skillTargetDirOf(target, scope, home, projectRoot ?? '') }))
      const manifestById = new Map(context.manifest.skills.map((skill) => [skill.id, skill]))
      const rows = [] as AgentCapabilityMatrixResult['targets']
      for (const entry of targets) {
        const statuses = await evaluateSkillStatus(context, environment, entry.dir)
        rows.push({
          agent: entry.target.agent,
          confidence: entry.target.confidence,
          agentSkillDir: entry.dir,
          executablePath: await environment.which(entry.target.agent),
          skills: statuses.map((status) => {
            const row = toAgentCapabilitySkillRow(status)
            const skill = manifestById.get(row.skillId)
            if (skill) {
              row.summary = skill.summary
              row.fileCount = skill.files.length
            }
            return row
          }),
        })
      }
      return { envId: environment.id, scope, projectRoot, skillsRoot: context.skillsRoot, targets: rows }
    } catch (error) {
      rewrapError(error)
    }
  },

  async installSkill(request: AgentCapabilityActionRequest): Promise<AgentCapabilityActionResult> {
    try {
      const environment = await resolveEnvironment(request.envId)
      const context = await loadContext()
      const target = findAgentSkillTarget(request.agent)
      if (!target?.supported) throw new UseCaseError('UNSUPPORTED_AGENT', 2, `agent "${request.agent}" is not supported for skill install`, '选择受支持的 Agent')
      const home = await environment.homeDir()
      const scope: AgentCapabilityScope = request.scope === 'project' ? 'project' : 'user'
      const projectRoot = scope === 'project' && request.projectPath ? toEnvironmentPath(environment, request.projectPath) : ''
      const agentSkillDir = skillTargetDirOf(target, scope, home, projectRoot)
      const statuses = await evaluateSkillStatus(context, environment, agentSkillDir, request.skillId)
      const state = statuses[0]?.state ?? 'not_installed'
      const base = { context, targetEnvironment: environment, agentSkillDir, skillId: request.skillId, appId: APP_ID, appVersion: app.getVersion() }
      const outcome = state === 'not_installed' ? await installSkill({ ...base, agent: target.agent }) : await updateSkill(base)
      return { skillId: outcome.skillId, state: outcome.state, noop: outcome.noop }
    } catch (error) {
      rewrapError(error)
    }
  },

  async readSkillDoc(request: AgentCapabilitySkillDocRequest): Promise<AgentCapabilitySkillDocResult> {
    try {
      const context = await loadContext()
      const skill = context.manifest.skills.find((entry) => entry.id === request.skillId)
      if (!skill) return { found: false, markdown: null, files: [] }
      let markdown: string | null = null
      try {
        const raw = await context.sourceEnvironment.fs.readFile(`${context.skillsRoot}/${skill.entry}`)
        markdown = raw.length > 200_000 ? `${raw.slice(0, 200_000)}\n…` : raw
      } catch {
        markdown = null
      }
      return { found: true, markdown, files: skill.files }
    } catch (error) {
      rewrapError(error)
    }
  },
}
