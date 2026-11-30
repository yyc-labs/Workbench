import net from 'node:net'
import { ProjectRootError, resolveProjectRoot } from '../../application/project/resolve-project-root'
import { loadSkillContext, resolveAgentTarget, skillTargetDirOf } from '../../application/skill/install-skill'
import { evaluateSkillStatus } from '../../application/skill/uninstall-skill'
import { UseCaseError } from '../../application/useCaseError'
import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { createWslEnvironment, listWslDistros } from '../../infrastructure/environment/wsl'
import { SKILL_MANIFEST_VERSION } from '../../shared/agentSkillManifest'
import { AGENT_SKILL_TARGETS } from '../../shared/agentSkillTargets'
import { CLI_EXIT, type DoctorCheck, YWORKBENCH_MANIFEST_SUPPORTS } from '../../shared/yworkbenchContract'
import { skillsRootCandidates } from '../env'
import { type CliContext, cliVersion } from '../output'

/**
 * doctor（docs/todo/22 §8）：默认 quick —— Agent 修改文件前后随手可跑；
 * --deep —— 全 distro、全 agent、Skill 全矩阵、网关检查。
 */

async function checkWritable(environment: EnvironmentAdapter, dir: string, label: string): Promise<DoctorCheck> {
  const probe = `${dir}/.yworkbench-write-probe-${Date.now()}`
  try {
    await environment.fs.mkdir(dir)
    await environment.fs.writeFile(probe, '')
    await environment.fs.removeFile(probe)
    return { id: `writable:${label}`, group: 'agent', status: 'ok', detail: `${dir} writable` }
  } catch (error) {
    return { id: `writable:${label}`, group: 'agent', status: 'error', detail: `${dir} not writable: ${error instanceof Error ? error.message : String(error)}`, hint: '检查目录权限或先手动创建' }
  }
}

async function tcpOpen(port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (value: boolean): void => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs)
    socket.on('connect', () => done(true))
    socket.on('timeout', () => done(false))
    socket.on('error', () => done(false))
  })
}

export async function runDoctor(ctx: CliContext, environment: EnvironmentAdapter, local: EnvironmentAdapter, args: string[]): Promise<never> {
  const deep = args.includes('--deep')
  const checks: DoctorCheck[] = []
  const push = (check: DoctorCheck): void => {
    checks.push(check)
  }

  // 版本组
  push({ id: 'cli-version', group: 'version', status: 'ok', detail: `yworkbench ${cliVersion()} (schema ${ctx.base('doctor').schemaVersion}, diagnostics ${ctx.base('doctor').diagnosticContractVersion})` })
  push({ id: 'manifest-support', group: 'version', status: YWORKBENCH_MANIFEST_SUPPORTS.includes(SKILL_MANIFEST_VERSION) ? 'ok' : 'warn', detail: `supported manifestVersion: ${YWORKBENCH_MANIFEST_SUPPORTS.join(', ')} (current ${SKILL_MANIFEST_VERSION})` })

  // 运行时组
  const [nodeMajor = 0, nodeMinor = 0] = process.versions.node.split('.').map((part) => Number.parseInt(part, 10))
  const nodeSupported = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 5)
  push(nodeSupported ? { id: 'node', group: 'runtime', status: 'ok', detail: `node ${process.versions.node}` } : { id: 'node', group: 'runtime', status: 'error', detail: `node ${process.versions.node} < 22.5`, hint: '升级 Node 后重新执行 npm install -g yworkbench' })
  const entry = (process.argv[1] ?? '').replace(/\\/g, '/')
  push(entry.includes('/node_modules/yworkbench/dist/') ? { id: 'install-source', group: 'runtime', status: 'ok', detail: entry } : { id: 'install-source', group: 'runtime', status: 'warn', detail: `running a loose bundle: ${entry || '(unknown)'}`, hint: 'npm install -g yworkbench 让命令进 PATH' })

  // 环境组
  push({ id: 'current-env', group: 'environment', status: 'ok', detail: environment.id })
  if (deep && environment.id === 'windows') {
    try {
      const distros = await listWslDistros()
      push({ id: 'wsl-distros', group: 'environment', status: distros.length > 0 ? 'ok' : 'warn', detail: distros.length > 0 ? distros.join(', ') : 'no WSL distros found', hint: distros.length === 0 ? 'wsl --install 或改用 --env windows' : undefined })
      if (distros.length > 0) {
        const probe = distros.find((entry) => entry.toLowerCase().includes('ubuntu')) ?? distros[0]
        const mount = await createWslEnvironment(String(probe)).run('test', ['-d', '/mnt/c'])
        push(mount.code === 0 ? { id: 'mnt-c', group: 'environment', status: 'ok', detail: `${probe}:/mnt/c mounted` } : { id: 'mnt-c', group: 'environment', status: 'warn', detail: `${probe}:/mnt/c not mounted (degraded cross-fs)`, hint: 'docs/todo/22 §4.4' })
      }
    } catch (error) {
      push({ id: 'wsl-distros', group: 'environment', status: 'warn', detail: error instanceof Error ? error.message : String(error) })
    }
  }

  // Agent 组
  let autoTarget: (typeof AGENT_SKILL_TARGETS)[number] | null = null
  let candidates: string[] = []
  let projectRoot: string | null = null
  try {
    projectRoot = await resolveProjectRoot({ environment: local, cwd: process.cwd() })
  } catch {
    projectRoot = null
  }
  try {
    autoTarget = await resolveAgentTarget({ agent: 'auto', environment, projectRoot: projectRoot ?? undefined })
    push({ id: 'agent-auto', group: 'agent', status: 'ok', detail: `auto → ${autoTarget.agent} (${autoTarget.confidence})` })
  } catch (error) {
    if (error instanceof UseCaseError) candidates = error.candidates ?? []
    push({ id: 'agent-auto', group: 'agent', status: 'warn', detail: error instanceof Error ? error.message : String(error), hint: '用 --agent 显式指定' })
  }
  if (autoTarget) {
    const home = await environment.homeDir()
    const dir = skillTargetDirOf(autoTarget, 'user', home, '')
    push(await checkWritable(environment, dir, autoTarget.agent))
    const executable = await environment.which(autoTarget.agent === 'claude' ? 'claude' : autoTarget.agent === 'codex' ? 'codex' : autoTarget.agent)
    push(executable ? { id: `agent-bin:${autoTarget.agent}`, group: 'agent', status: 'ok', detail: executable } : { id: `agent-bin:${autoTarget.agent}`, group: 'agent', status: 'warn', detail: `${autoTarget.agent} executable not on PATH in ${environment.id}`, hint: '仅提示：目录可写即可安装 skill' })
  }
  if (deep) {
    for (const target of AGENT_SKILL_TARGETS.filter((entry) => entry.supported && entry.confidence === 'provisional')) {
      push({ id: `confidence:${target.agent}`, group: 'agent', status: 'warn', detail: `${target.agent} is provisional (no integration evidence)`, hint: '实机验证后回写 verification（§16.2）' })
    }
  }

  // 集成/项目（需要 context）
  let context = null as Awaited<ReturnType<typeof loadSkillContext>> | null
  try {
    context = await loadSkillContext(local, skillsRootCandidates(process.argv[1] ?? '.', process.cwd()))
  } catch {
    push({ id: 'skills-root', group: 'integration', status: 'error', detail: 'skills/manifest.json not reachable from this CLI location', hint: '执行 npm install -g yworkbench 重装，或设置 YWORKBENCH_SKILLS_ROOT' })
  }

  if (context) {
    push({ id: 'skills-root', group: 'integration', status: 'ok', detail: context.skillsRoot })
    const matrix = autoTarget ? [autoTarget] : deep ? AGENT_SKILL_TARGETS.filter((entry) => entry.supported) : []
    const home = await environment.homeDir()
    for (const target of matrix) {
      const dir = skillTargetDirOf(target, 'user', home, '')
      const entries = await evaluateSkillStatus(context, environment, dir)
      const bad = entries.filter((entry) => !['installed', 'not_installed'].includes(entry.state))
      push(
        bad.length === 0
          ? { id: `skills:${target.agent}`, group: 'skill', status: 'ok', detail: `${dir}: ${entries.length} skill(s) ok` }
          : { id: `skills:${target.agent}`, group: 'skill', status: 'warn', detail: `${dir}: ${bad.map((entry) => `${entry.skillId}=${entry.state}`).join(', ')}`, hint: 'yworkbench skill status / diff / cleanup' },
      )
    }
  }
  if (deep) {
    const gatewayRunning = await tcpOpen(17373)
    push({ id: 'gateway', group: 'integration', status: 'ok', detail: `GUI transcript gateway ${gatewayRunning ? 'running' : 'not running'} (:17373, info only)` })
  }

  // 项目组
  push(projectRoot ? { id: 'project-root', group: 'project', status: 'ok', detail: projectRoot } : { id: 'project-root', group: 'project', status: 'warn', detail: 'no project root in current directory', hint: '进入项目目录或用 --project 显式指定' })

  const errors = checks.filter((check) => check.status === 'error').length
  const warnings = checks.filter((check) => check.status === 'warn').length
  ctx.result('doctor', {
    valid: errors === 0,
    data: { mode: deep ? 'deep' : 'quick', env: environment.id, checks, summary: { total: checks.length, ok: checks.length - errors - warnings, warn: warnings, error: errors } },
  })
  if (!ctx.json) {
    for (const check of checks) ctx.human(`${check.status.toUpperCase().padEnd(5)} [${check.group}] ${check.id}: ${check.detail}${check.hint ? ` — ${check.hint}` : ''}`)
    ctx.human(`${checks.length} checks: ${errors} error(s), ${warnings} warn(s)`)
  }
  process.exit(errors > 0 ? CLI_EXIT.business : CLI_EXIT.ok)
}
