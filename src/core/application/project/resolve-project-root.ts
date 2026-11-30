import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { CLI_ERROR_CODES } from '../../shared/yworkbenchContract'

/**
 * 项目根解析（docs/todo/22 §4.5）：所有需要项目上下文的操作共用同一入口，
 * 禁止「这条命令猜 CWD、那条命令猜 git root」的分裂行为。
 * 显式 --project > 从 cwd 上溯 .yworkbench/ > 上溯 git 根标记；找不到/不唯一 → 报错（退出码 2）。
 */

export class ProjectRootError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'ProjectRootError'
  }
}

export interface ResolveProjectRootInput {
  environment: EnvironmentAdapter
  /** 显式 --project <path>，realpath 后即为项目根。 */
  explicitPath?: string
  /** 探测起点（绝对路径）；跨环境目标未显式指定时不允许猜。 */
  cwd?: string
}

function parentOf(dirPath: string): string | null {
  const trimmed = dirPath.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (cut <= 0) return null
  return trimmed.slice(0, cut)
}

export async function resolveProjectRoot(input: ResolveProjectRootInput): Promise<string> {
  const { environment } = input
  if (input.explicitPath) {
    const resolved = await environment.resolveUserPath(input.explicitPath)
    try {
      return await environment.fs.realpath(resolved)
    } catch {
      throw new ProjectRootError(CLI_ERROR_CODES.projectRootNotFound, `project path does not exist: ${input.explicitPath}`, '用 --project 指定存在的项目目录')
    }
  }

  let cursor = input.cwd ? await environment.resolveUserPath(input.cwd) : null
  if (!cursor) {
    throw new ProjectRootError(CLI_ERROR_CODES.projectRootAmbiguous, 'no project root: current working directory does not apply to the target environment', '用 --project 显式指定项目路径')
  }
  cursor = cursor.replace(/[\\/]+$/, '')

  let gitRoot: string | null = null
  const visited = new Set<string>()
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    if (await environment.fs.exists(`${cursor}/.yworkbench`)) return cursor
    if (!gitRoot && (await environment.fs.exists(`${cursor}/.git`))) gitRoot = cursor
    cursor = parentOf(cursor) ?? ''
  }

  if (gitRoot) return gitRoot
  throw new ProjectRootError(CLI_ERROR_CODES.projectRootNotFound, 'no project root found: neither .yworkbench/ nor .git/ exists in this directory or its ancestors', '用 --project 显式指定项目路径')
}
