/**
 * Git for Windows 的 bash 探测（Windows）。
 *
 * 系统 PATH 里 `C:\Windows\System32\bash.exe` 是 WSL 启动器，通常排在 Git for Windows 之前；
 * 子进程里裸 `bash` 一旦命中它就会冷启动整台 WSL 虚拟机。Agent 子进程与 Host Terminal
 * 都必须显式找到 Git Bash，不能依赖 PATH 顺序。
 */
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

export interface GitBashLookupDeps {
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
}

function findExecutableOnPath(name: string, env: NodeJS.ProcessEnv, exists: (path: string) => boolean): string | null {
  const pathValue = env.PATH ?? env.Path ?? ''
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((item) => item.trim())
    .filter(Boolean)
  for (const directory of pathValue.split(delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`)
      if (exists(candidate)) return candidate
    }
  }
  return null
}

/** git.exe 可能位于 <root>/cmd、<root>/bin 或 <root>/mingw64/bin：向上找 bin/bash.exe。 */
function gitBashCandidates(gitExe: string): string[] {
  const candidates: string[] = []
  let directory = dirname(gitExe)
  for (let depth = 0; depth < 4; depth += 1) {
    candidates.push(join(directory, 'bin', 'bash.exe'), join(directory, 'usr', 'bin', 'bash.exe'))
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return candidates
}

let cachedGitBashPath: string | null | undefined

/** 未注入 exists 时结果进程内缓存：PATH 与安装位置在一次运行期间不会变。 */
export function resolveGitBashPath(deps: GitBashLookupDeps = {}): string | null {
  const env = deps.env ?? process.env
  const exists = deps.exists ?? existsSync
  const injected = deps.exists !== undefined
  if (!injected && cachedGitBashPath !== undefined) return cachedGitBashPath

  const candidates: string[] = []
  const gitExe = findExecutableOnPath('git', env, exists)
  if (gitExe) candidates.push(...gitBashCandidates(gitExe))
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs') : undefined]) {
    if (root) candidates.push(join(root, 'Git', 'bin', 'bash.exe'), join(root, 'Git', 'usr', 'bin', 'bash.exe'))
  }

  const found = candidates.find((candidate) => exists(candidate)) ?? null
  if (!injected) cachedGitBashPath = found
  return found
}
