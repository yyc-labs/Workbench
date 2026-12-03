import { getAiRuntimeProfileCli } from '../../../shared/aiRuntimeProfiles'
import { isLikelyWslEntrypointPath, shouldUseWslForRuntimeEntrypoint } from '../../../shared/runtimeEntrypoint'
import type { AiCommitConfig, AiEnvironmentConfig, AiExecutionMode, AiRuntimeProfile, AppConfig, Capability, RuntimeDiagnostics, RuntimeSessionInfo } from '../../../shared/types'
import { resolveWslVsCodeTarget } from '../shell/openers'
import { isWslDistroRunning } from '../wsl-background-access'
import { wslBridge } from '../wsl-bridge'
import { availableModesForCapability, migrateLegacyEnvironment } from './platform-detector'
import type { AiCommitLaunchPlan, AiExecutionProvider, ProviderContext, RuntimeLaunchPlan } from './provider-types'
import { customScriptProvider } from './providers/custom-script-provider'
import { disabledProvider } from './providers/disabled-provider'
import { posixNativeProvider } from './providers/posix-native-provider'
import { windowsNativeProvider } from './providers/windows-native-provider'
import { windowsWslProvider } from './providers/windows-wsl-provider'

const PROVIDERS: AiExecutionProvider[] = [windowsWslProvider, windowsNativeProvider, posixNativeProvider, customScriptProvider, disabledProvider]

function normalizeAiCommitConfig(input: AppConfig['aiCommit'] | undefined): AiCommitConfig {
  return {
    enabled: input?.enabled ?? true,
    apiBaseUrl: input?.apiBaseUrl || 'https://api.openai.com/v1',
    apiKey: input?.apiKey || '',
    model: input?.model || 'gpt-4o-mini',
    wslPwshPath: input?.wslPwshPath || '/snap/bin/pwsh',
    split: input?.split ?? false,
    splitMaxBatches: input?.splitMaxBatches ?? 4,
    maxBullets: input?.maxBullets ?? 8,
  }
}

export class AiEnvironmentController {
  constructor(
    private readonly getCapability: () => Capability | null,
    private readonly setCapability: (capability: Capability) => void,
    private readonly getConfig: () => AppConfig,
  ) {}

  getEnvironmentConfig(): AiEnvironmentConfig {
    const capability = this.requireCapability()
    const config = this.getConfig()
    return migrateLegacyEnvironment(config.aiEnvironment, capability, {
      runtimeLauncherScript: config.runtimeLauncherScript,
      aiCommitEntrypoint: config.aiEnvironment?.aiCommitEntrypoint,
    })
  }

  getAvailableModes(): AiExecutionMode[] {
    return availableModesForCapability(this.requireCapability())
  }

  async diagnoseRuntime(profile?: AiRuntimeProfile | null): Promise<RuntimeDiagnostics> {
    await this.ensureCapabilityForMode(this.getProfileModeOverride(profile))
    const provider = await this.getProvider(this.getProfileModeOverride(profile))
    const diagnostics = await provider.diagnose(this.buildContext(this.getProfileModeOverride(profile), profile))
    const profileIssue = this.getRuntimeProfileIssue(profile)
    return {
      ...diagnostics,
      supported: profileIssue ? false : diagnostics.supported,
      availableModes: this.getAvailableModes(),
      issues: profileIssue && !diagnostics.issues.includes(profileIssue) ? [...diagnostics.issues, profileIssue] : diagnostics.issues,
    }
  }

  async resolveRuntimeLaunch(input: { projectId: string; projectPath: string; cli: 'claude' | 'codex' | 'codebuddy'; profile?: AiRuntimeProfile }): Promise<RuntimeLaunchPlan> {
    const profileIssue = this.getRuntimeProfileIssue(input.profile)
    if (profileIssue) throw new Error(profileIssue)
    const modeOverride = this.getProfileModeOverride(input.profile)
    await this.ensureCapabilityForMode(modeOverride)
    const provider = await this.getProvider(modeOverride)
    return provider.resolveRuntimeLaunch(this.buildContext(modeOverride, input.profile), {
      ...input,
      cli: getAiRuntimeProfileCli(input.profile, input.cli),
    })
  }

  async resolveAiCommitLaunch(input: { repoRoot: string; scriptPath: string; scriptWslPath?: string | null; aiCommitConfig?: AiCommitConfig }): Promise<AiCommitLaunchPlan> {
    const aiCommitConfig = normalizeAiCommitConfig(input.aiCommitConfig ?? this.getConfig().aiCommit)
    const provider = await this.getAiCommitProvider(input.repoRoot)
    return provider.resolveAiCommitLaunch(this.buildContext(), {
      ...input,
      cliConfig: {
        enabled: aiCommitConfig.enabled ?? true,
        apiBaseUrl: aiCommitConfig.apiBaseUrl || 'https://api.openai.com/v1',
        apiKey: aiCommitConfig.apiKey || '',
        model: aiCommitConfig.model || 'gpt-4o-mini',
        split: Boolean(aiCommitConfig.split),
        splitMaxBatches: Math.max(1, Math.min(12, Math.trunc(aiCommitConfig.splitMaxBatches ?? 4))),
        maxBullets: Math.max(1, Math.min(20, Math.trunc(aiCommitConfig.maxBullets ?? 8))),
        wslPwshPath: aiCommitConfig.wslPwshPath || '/snap/bin/pwsh',
      },
    })
  }

  async listRuntimeSessions(): Promise<RuntimeSessionInfo[]> {
    await this.ensureCapabilityForMode()
    const provider = await this.getProvider()
    if (!provider.listRuntimeSessions) return []
    return provider.listRuntimeSessions(this.buildContext())
  }

  async stopRuntimeSession(sessionName: string): Promise<boolean> {
    await this.ensureCapabilityForMode()
    const provider = await this.getProvider()
    if (!provider.stopRuntimeSession) return false
    return provider.stopRuntimeSession(this.buildContext(), sessionName)
  }

  private async getAiCommitProvider(repoRoot: string): Promise<AiExecutionProvider> {
    await this.ensureCapabilityForMode()
    let context = this.buildContext()
    const explicitAiCommitEntrypoint = context.config.aiCommitEntrypoint?.trim()

    if (explicitAiCommitEntrypoint) {
      if (this.shouldUseWslForCustomScript(explicitAiCommitEntrypoint)) {
        await this.ensureWslCapability()
        context = this.buildContext()
      }
      return customScriptProvider
    }

    if (context.capability.hostPlatform === 'windows') {
      const defaultDistro = context.config.wslDistro || context.capability.wslDistro || 'Ubuntu'
      const wslTarget = resolveWslVsCodeTarget(repoRoot, defaultDistro)
      if (wslTarget) {
        await this.ensureWslCapability()
        context = this.buildContext()
        if (await windowsWslProvider.isSupported(context)) {
          return windowsWslProvider
        }
        throw new Error(`WSL is required to run AI Commit for WSL repository: ${repoRoot}`)
      }
      return windowsNativeProvider
    }

    if (await posixNativeProvider.isSupported(context)) {
      return posixNativeProvider
    }

    return this.getProvider()
  }

  private async getProvider(modeOverride?: AiExecutionMode): Promise<AiExecutionProvider> {
    await this.ensureCapabilityForMode(modeOverride)
    const context = this.buildContext(modeOverride)
    const preferredMode = context.config.mode
    const provider = PROVIDERS.find((item) => item.mode === preferredMode)
    if (provider && (await provider.isSupported(context))) {
      return provider
    }

    for (const candidate of PROVIDERS) {
      if (candidate.mode === 'custom-script' || candidate.mode === 'disabled') continue
      if (await candidate.isSupported(context)) return candidate
    }
    return disabledProvider
  }

  private buildContext(modeOverride?: AiExecutionMode, runtimeProfile?: AiRuntimeProfile | null): ProviderContext {
    const capability = this.requireCapability()
    const config = this.getEnvironmentConfig()
    return {
      capability,
      config: modeOverride ? { ...config, mode: modeOverride } : config,
      aiCommitConfig: normalizeAiCommitConfig(this.getConfig().aiCommit),
      runtimeProfile: runtimeProfile ?? undefined,
    }
  }

  private async ensureCapabilityForMode(modeOverride?: AiExecutionMode): Promise<void> {
    const capability = this.requireCapability()
    if (capability.hostPlatform !== 'windows') return

    const config = this.getConfig()
    const preferredMode = modeOverride ?? config.aiEnvironment?.mode

    if (preferredMode === 'windows-wsl') {
      await this.ensureWslCapability()
      return
    }

    if (preferredMode === 'custom-script') {
      const entrypoint = config.aiEnvironment?.runtimeEntrypoint?.trim() || ''
      if (this.shouldUseWslForCustomScript(entrypoint, config.aiEnvironment)) {
        await this.ensureWslCapability()
      }
    }
  }

  private shouldUseWslForCustomScript(entrypoint: string, aiEnvironment?: AiEnvironmentConfig): boolean {
    if (aiEnvironment?.runtimeEntrypointConfig) {
      return shouldUseWslForRuntimeEntrypoint(aiEnvironment)
    }
    const normalized = entrypoint.trim()
    if (!normalized) return false
    return isLikelyWslEntrypointPath(normalized)
  }

  private async ensureWslCapability(): Promise<Capability> {
    const capability = this.requireCapability()
    if (capability.hostPlatform !== 'windows') return capability
    if (capability.hasWsl && capability.wslDistro) return capability
    if (!wslBridge.isAvailable()) {
      return capability
    }

    const wslDistro = wslBridge.getDistro()
    const nextCapability: Capability = {
      ...capability,
      hasWsl: true,
      hasTmux: false,
      wslDistro,
      // getShell() execs inside the distro and would cold-start WSL; only probe
      // when it is already running, otherwise keep the default bash (launch
      // paths pass literal bash in their wsl.exe args).
      wslShell: isWslDistroRunning(wslDistro) ? wslBridge.getShell() : capability.wslShell || 'bash',
    }
    this.setCapability(nextCapability)
    return nextCapability
  }

  private getProfileModeOverride(profile?: AiRuntimeProfile | null): AiExecutionMode | undefined {
    const mode = profile?.mode
    if (!mode || mode === 'inherit') return undefined
    return mode
  }

  private getRuntimeProfileIssue(profile?: AiRuntimeProfile | null): string | null {
    if (profile?.kind === 'custom' && !profile.command?.trim()) {
      return `Runtime profile command is not configured: ${profile.name}`
    }
    return null
  }

  private requireCapability(): Capability {
    const capability = this.getCapability()
    if (!capability) {
      throw new Error('Capability is not initialized')
    }
    return capability
  }
}
