import { createHash } from 'crypto'
import { basename } from 'path'
import type { AiShell, RuntimeDiagnostics, RuntimeSessionInfo } from '../../../../shared/types'
import { tmuxManager } from '../../tmux-manager'
import { isWslDistroRunning } from '../../wsl-background-access'
import { wslBridge } from '../../wsl-bridge'
import type { AiExecutionProvider, ProviderContext } from '../provider-types'
import { buildEnvPrefix, buildProfileAwareSessionName, buildProfileCommandLine, buildRuntimeProfileEnv, quoteBashSingle } from '../runtime-profile-launch'

function normalizeRuntimeCli(cli?: 'claude' | 'codex' | 'codebuddy'): 'claude' | 'codex' | 'codebuddy' {
  if (cli === 'codebuddy') return 'codebuddy'
  return cli === 'codex' ? 'codex' : 'claude'
}

function normalizeWslShell(shell?: string): AiShell {
  if (shell === 'pwsh') return 'pwsh'
  if (shell === 'zsh') return 'zsh'
  if (shell === 'sh') return 'sh'
  return 'bash'
}

function buildRuntimeSessionName(projectPath: string, cli?: 'claude' | 'codex' | 'codebuddy'): string {
  const normalizedCli = normalizeRuntimeCli(cli)
  const wslPath = wslBridge.toWslPath(projectPath)
  if (normalizedCli === 'codex') {
    const legacyMd5 = createHash('md5').update(wslPath).digest('hex').slice(0, 6)
    return `${basename(projectPath)}-${legacyMd5}`
  }
  const cliAwareMd5 = createHash('md5').update(`${normalizedCli}:${wslPath}`).digest('hex').slice(0, 6)
  return `${basename(projectPath)}-${normalizedCli}-${cliAwareMd5}`
}

function buildManagedRuntimeCommand(projectPath: string, input: Parameters<AiExecutionProvider['resolveRuntimeLaunch']>[1], context: ProviderContext): string {
  const sessionName = buildProfileAwareSessionName(projectPath, input.profile, input.cli, buildRuntimeSessionName, wslBridge.toWslPath(projectPath))
  const projectWslPath = wslBridge.toWslPath(projectPath)
  const commandLine = buildProfileCommandLine(input.profile, input.cli, projectWslPath)
  const launchEnv = buildRuntimeProfileEnv({
    profile: input.profile,
    fallbackCli: input.cli,
    projectPath,
    resolvedProjectPath: projectWslPath,
    sessionName,
    commandLine,
  })
  const envPrefix = buildEnvPrefix(launchEnv)
  const tmuxCommand = tmuxManager.attachOrCreateCommand(sessionName, `cd '${quoteBashSingle(projectWslPath)}' && ${envPrefix} exec ${commandLine}`, projectWslPath)
  return `exec bash -ilc '${quoteBashSingle(tmuxCommand)}'`
}

export const windowsWslProvider: AiExecutionProvider = {
  mode: 'windows-wsl',
  label: 'Windows WSL',

  isSupported(context) {
    return context.capability.hostPlatform === 'windows' && context.capability.hasWsl
  },

  async diagnose(context): Promise<RuntimeDiagnostics> {
    const issues: string[] = []
    const hasWsl = context.capability.hasWsl
    const hasTmux = hasWsl ? await wslBridge.hasTmux() : false
    const distro = context.config.wslDistro || context.capability.wslDistro

    if (!hasWsl) issues.push('WSL is not available')
    if (!hasTmux) issues.push('tmux is not available in WSL')

    return {
      checkedAt: Date.now(),
      mode: 'windows-wsl',
      providerLabel: this.label,
      supported: hasWsl,
      hasWsl,
      hasTmux,
      distro,
      shell: normalizeWslShell(hasWsl ? wslBridge.getShell() : context.capability.wslShell),
      issues,
    }
  },

  async resolveRuntimeLaunch(context, input) {
    const sessionName = buildProfileAwareSessionName(input.projectPath, input.profile, input.cli, buildRuntimeSessionName, wslBridge.toWslPath(input.projectPath))
    return {
      mode: 'windows-wsl',
      sessionName,
      providerLabel: this.label,
      supportsManagedSessions: true,
      startCommand: 'wsl.exe',
      startArgs: ['-d', context.config.wslDistro || context.capability.wslDistro || 'Ubuntu', '--', 'bash', '-lc', buildManagedRuntimeCommand(input.projectPath, input, context)],
      detached: true,
      windowsHide: true,
      shell: false,
      openStrategy: 'wt-wsl-tmux',
      stopStrategy: 'tmux',
    }
  },

  async resolveAiCommitLaunch(context, input) {
    const quotedArgs = [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      input.scriptWslPath || wslBridge.toWslPath(input.scriptPath),
      '-All',
      ...(input.cliConfig.enabled ? ['-UseAi'] : []),
      ...(input.cliConfig.split ? ['-Split', '-SplitMaxBatches', String(input.cliConfig.splitMaxBatches)] : []),
      '-MaxBullets',
      String(input.cliConfig.maxBullets),
      ...(input.cliConfig.apiBaseUrl ? ['-ApiBaseUrl', input.cliConfig.apiBaseUrl] : []),
      ...(input.cliConfig.apiKey ? ['-ApiKey', input.cliConfig.apiKey] : []),
      ...(input.cliConfig.model ? ['-Model', input.cliConfig.model] : []),
    ]
    const preferredPwsh = quoteBashSingle(input.cliConfig.wslPwshPath)
    const quoted = quotedArgs.map((item) => `'${quoteBashSingle(item)}'`).join(' ')
    const wslTargetPath = wslBridge.toWslPath(input.repoRoot)
    const command = ['set -euo pipefail', `cd '${quoteBashSingle(wslTargetPath)}'`, `if [ -x '${preferredPwsh}' ]; then`, `  exec '${preferredPwsh}' ${quoted}`, 'else', `  exec pwsh ${quoted}`, 'fi'].join('\n')

    return {
      mode: 'windows-wsl',
      providerLabel: this.label,
      command: 'wsl.exe',
      args: ['-d', context.config.wslDistro || context.capability.wslDistro || 'Ubuntu', '--', 'bash', '-lc', command],
      cwd: input.repoRoot,
      shell: false,
      outputLabel: 'wsl-pwsh',
    }
  },

  async listRuntimeSessions(context): Promise<RuntimeSessionInfo[]> {
    // Background refreshes must not wake the WSL VM: no running distro means no tmux sessions to report.
    if (!isWslDistroRunning(context.config.wslDistro || context.capability.wslDistro)) return []
    if (!(await wslBridge.hasTmux())) return []
    const sessions = await tmuxManager.listLauncherSessions()
    return sessions.map((item) => ({
      sessionName: item.sessionName,
      projectId: item.projectId,
      createdAt: item.createdAt,
      status: item.status,
      mode: 'windows-wsl',
    }))
  },

  async stopRuntimeSession(context, sessionName: string): Promise<boolean> {
    if (!isWslDistroRunning(context.config.wslDistro || context.capability.wslDistro)) return false
    if (!(await wslBridge.hasTmux())) return false
    return tmuxManager.killSession(sessionName)
  },
}
