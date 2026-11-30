import path from 'node:path'
import { validateSceneFile as validateSceneFileUseCase } from '../../../application/scene/validate-scene-file'
import type { EnvironmentAdapter } from '../../../infrastructure/environment/environment'
import { createWindowsEnvironment, toPosix } from '../../../infrastructure/environment/windows'
import { createWslEnvironment, toWslPath } from '../../../infrastructure/environment/wsl'
import type { SceneValidateFileRequest, SceneValidateFileResult } from '../../../shared/sceneValidation/types'
import type { Capability } from '../../../shared/types'

/**
 * GUI scene 校验接线（docs/todo/22 §3/§11）：主进程按请求的 useWsl 动态选择
 * Windows/WSL adapter，校验本体与 CLI 共用 application 用例 validateSceneFile。
 */

const WSL_UNC = /^\\+wsl(?:\.localhost|\$)\\+([^\\]+)\\+(.*)$/i
const DRIVE_PATH = /^[A-Za-z]:[\\/]/

type EnvSelection = { environment: EnvironmentAdapter; toPath: (inputPath: string) => string }

function uncInnerPath(inputPath: string): string | null {
  const unc = WSL_UNC.exec(inputPath)
  return unc?.[2] !== undefined ? `/${unc[2].replace(/\\/g, '/')}` : null
}

function selectEnvironment(request: SceneValidateFileRequest, getCapability: () => Capability | null): EnvSelection {
  const uncDistro = WSL_UNC.exec(request.filePath)?.[1]
  if (uncDistro) {
    return {
      environment: createWslEnvironment(uncDistro),
      toPath: (inputPath) => uncInnerPath(inputPath) ?? toPosix(inputPath),
    }
  }
  if (request.useWsl && DRIVE_PATH.test(request.filePath)) {
    const distro = getCapability()?.wslDistro || 'Ubuntu-22.04'
    return {
      environment: createWslEnvironment(distro),
      toPath: (inputPath) => (DRIVE_PATH.test(inputPath) ? toWslPath(inputPath) : toPosix(inputPath)),
    }
  }
  return { environment: createWindowsEnvironment(), toPath: toPosix }
}

export const sceneValidationService = {
  async validateFile(request: SceneValidateFileRequest, getCapability: () => Capability | null): Promise<SceneValidateFileResult> {
    const { environment, toPath } = selectEnvironment(request, getCapability)
    const output = await validateSceneFileUseCase({
      filePath: toPath(request.filePath),
      environment,
      projectRoot: request.projectRoot ? toPath(request.projectRoot) : undefined,
    })
    return {
      ok: !output.diagnostics.some((diagnostic) => diagnostic.level === 'error'),
      manifest: (output.manifest ?? null) as Record<string, unknown> | null,
      diagnostics: output.diagnostics.map((diagnostic) => ({ level: diagnostic.level, code: diagnostic.code, message: diagnostic.message, path: diagnostic.path, file: diagnostic.file ? path.posix.normalize(diagnostic.file) : undefined })),
    }
  },
}
