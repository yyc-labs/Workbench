import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { REQUIREMENT_DISPATCH_PROVIDERS } from '../../../shared/requirement/requirementDispatchProviders'
import { isLikelyWslEntrypointPath } from '../../../shared/runtimeEntrypoint'
import { wslBridge } from '../wsl-bridge'

const execFileAsync = promisify(execFile)

export type RequirementDispatchProviderAvailability = { id: string; available: boolean }

/** 与派发实际落点一致：WSL 项目路径（/... 或 \\wsl.localhost\...）在 WSL 里探测，其余在本机探测。 */
function isWslProjectPath(projectPath: string): boolean {
  const trimmed = projectPath.trim()
  return isLikelyWslEntrypointPath(trimmed) || /^\\\\wsl(\.localhost|\$)\\/i.test(trimmed)
}

async function hasNativeBinary(binary: string): Promise<boolean> {
  try {
    await execFileAsync('where.exe', [binary], { timeout: 5000, windowsHide: true })
    return true
  } catch {
    return false
  }
}

/**
 * 探测派发 provider 在目标环境是否可用。二进制名来自内置目录（非用户输入），
 * 探测命令本身不携带任何可变内容。
 */
export async function detectRequirementDispatchProviders(projectPath: string): Promise<RequirementDispatchProviderAvailability[]> {
  if (isWslProjectPath(projectPath)) {
    if (!wslBridge.isAvailable()) {
      return REQUIREMENT_DISPATCH_PROVIDERS.map((provider) => ({ id: provider.id, available: false }))
    }
    return await Promise.all(
      REQUIREMENT_DISPATCH_PROVIDERS.map(async (provider) => {
        try {
          // 与 tmux 会话同款交互式登录 shell，PATH 口径一致（nvm/自建 bin 目录才看得见）。
          await wslBridge.execBashInteractiveLogin(`command -v ${provider.binary}`)
          return { id: provider.id, available: true }
        } catch {
          return { id: provider.id, available: false }
        }
      }),
    )
  }
  return await Promise.all(REQUIREMENT_DISPATCH_PROVIDERS.map(async (provider) => ({ id: provider.id, available: await hasNativeBinary(provider.binary) })))
}
