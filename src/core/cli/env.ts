import path from 'node:path'
import { UseCaseError } from '../application/useCaseError'
import type { EnvironmentAdapter } from '../infrastructure/environment/environment'
import { EnvironmentError } from '../infrastructure/environment/environment'
import { createWindowsEnvironment, toPosix } from '../infrastructure/environment/windows'
import { createWslEnvironment, toWslPath } from '../infrastructure/environment/wsl'
import { CLI_ERROR_CODES } from '../shared/yworkbenchContract'

/** --env 解析（docs/todo/22 §4.3）：auto → 本进程环境；wsl:<distro> → WSL adapter（仅 Windows 宿主可跨）。 */

export async function resolveEnvironment(spec: string | undefined): Promise<{ environment: EnvironmentAdapter; local: EnvironmentAdapter }> {
  const local = createWindowsEnvironment()
  const normalized = (spec ?? 'auto').trim().toLowerCase()
  if (normalized === 'auto' || normalized === 'windows') {
    if (normalized === 'windows' && local.id.startsWith('wsl:')) {
      throw new EnvironmentError('running inside WSL: --env windows is not available from a WSL process', '在 Windows 终端执行该命令，或使用 --env auto 操作当前 WSL 环境')
    }
    return { environment: local, local }
  }
  const wslMatch = /^wsl:(.+)$/.exec(normalized)
  if (!wslMatch) {
    throw new UseCaseError(CLI_ERROR_CODES.usageError, 2, `unknown --env: ${spec}`, 'supported: auto | windows | wsl:<distro>')
  }
  const distro = (wslMatch[1] ?? '').trim()
  if (process.env.WSL_DISTRO_NAME && distro === process.env.WSL_DISTRO_NAME.toLowerCase()) {
    return { environment: local, local }
  }
  if (local.id !== 'windows') {
    throw new EnvironmentError(`cannot target wsl:${distro} from a non-Windows host`, '在 Windows 侧运行该命令')
  }
  return { environment: createWslEnvironment(distro), local }
}

/** 目标环境内的文件路径：Windows 风格路径自动互译（§4.3），WSL 目标下保持 WSL 路径。 */
export function toEnvironmentPath(environment: EnvironmentAdapter, inputPath: string): string {
  if (environment.id.startsWith('wsl:') && /^[A-Za-z]:[\\/]/.test(inputPath)) {
    return toWslPath(inputPath)
  }
  return toPosix(inputPath)
}

/**
 * skills 根定位（§6.1，npm 全局安装 / 仓库开发 统一）：
 * YWORKBENCH_SKILLS_ROOT > 包内 skills（npm 布局：`<pkg>/dist` 与 `<pkg>/skills` 同级）>
 * 仓库 skills（再上溯两级）> cwd/skills。
 */
export function skillsRootCandidates(argv1: string, cwd: string): string[] {
  const candidates: string[] = []
  const override = process.env.YWORKBENCH_SKILLS_ROOT
  if (override) candidates.push(toPosix(override))
  const bundleDir = path.dirname(argv1)
  candidates.push(toPosix(path.resolve(bundleDir, '..', 'skills')))
  candidates.push(toPosix(path.resolve(bundleDir, '..', '..', '..', 'skills')))
  candidates.push(toPosix(path.resolve(cwd, 'skills')))
  return Array.from(new Set(candidates))
}
