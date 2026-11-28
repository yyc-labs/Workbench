import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { BUILTIN_AGENT_LAUNCH_IDS, BUILTIN_AGENT_LAUNCH_TEMPLATES } from '../../../shared/agentHistory/agentLaunch'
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
 * 探测内置 agent 在目标环境是否可用。命令体来自拉起模板表（非用户输入），
 * 探测命令本身不携带任何可变内容。
 */
export async function detectRequirementDispatchProviders(projectPath: string): Promise<RequirementDispatchProviderAvailability[]> {
  const binaries = BUILTIN_AGENT_LAUNCH_IDS.map((id) => ({ id, binary: BUILTIN_AGENT_LAUNCH_TEMPLATES[id].binary }))
  if (isWslProjectPath(projectPath)) {
    if (!wslBridge.isAvailable()) {
      return binaries.map((entry) => ({ id: entry.id, available: false }))
    }
    return await Promise.all(
      binaries.map(async (entry) => {
        try {
          // 与 tmux 会话同款交互式登录 shell，PATH 口径一致（nvm/自建 bin 目录才看得见）。
          await wslBridge.execBashInteractiveLogin(`command -v ${entry.binary}`)
          return { id: entry.id, available: true }
        } catch {
          return { id: entry.id, available: false }
        }
      }),
    )
  }
  return await Promise.all(binaries.map(async (entry) => ({ id: entry.id, available: await hasNativeBinary(entry.binary) })))
}
