import { existsSync, lstatSync } from 'fs'
import { join } from 'path'
import { SYSTEM_TOOL_IDS, buildSystemToolCandidatePaths, expandSystemToolInput, getSystemToolPlatform, isSystemToolSupported, normalizeSystemToolPaths, systemToolExecutable, type SystemToolCandidate, type SystemToolDetection, type SystemToolId, type SystemToolsDetection } from '../../../shared/systemTools'

/**
 * 系统工具路径解析：`用户配置 → PATH → 常见安装位置 → 裸命令名`。
 * 全部用 fs 探测（不 spawn 子进程），因此可以放心在热路径里调用，结果按工具缓存，
 * 配置变更或用户点「重新检测」时失效。
 */
let configuredPaths: Partial<Record<SystemToolId, string>> = {}
let detectionCache = new Map<SystemToolId, SystemToolDetection>()

export function configureSystemToolPaths(value: unknown): void {
  const next = normalizeSystemToolPaths(value)
  if (JSON.stringify(next) === JSON.stringify(configuredPaths)) return
  configuredPaths = next
  detectionCache = new Map()
}

export function getConfiguredSystemToolPaths(): Partial<Record<SystemToolId, string>> {
  return { ...configuredPaths }
}

export function getConfiguredSystemToolPath(id: SystemToolId): string | null {
  return configuredPaths[id] ?? null
}

/**
 * 路径是否存在。
 *
 * Windows 的「应用执行别名」（Store 版 pwsh.exe、wt.exe）是零字节 reparse point，
 * 跟随链接的 stat / existsSync 会直接报 EACCES，只有 lstat 能确认文件在。
 */
export function systemToolFilePathExists(target: string): boolean {
  try {
    if (existsSync(target)) return true
  } catch {
    // 落到下面的 lstat 再试一次。
  }
  try {
    const stats = lstatSync(target)
    return stats.isFile() || stats.isSymbolicLink()
  } catch {
    return false
  }
}

function stripQuotes(value: string): string {
  return value
    .trim()
    .replace(/^["']+/, '')
    .replace(/["']+$/, '')
}

/** 在 PATH 里按可执行名查找，返回绝对路径。 */
function findOnPath(executable: string, platform: 'win32' | 'darwin' | 'linux'): string | null {
  const pathValue = process.env.PATH ?? process.env.Path ?? ''
  if (!pathValue) return null
  const directories = pathValue.split(platform === 'win32' ? ';' : ':')
  for (const rawDirectory of directories) {
    const directory = stripQuotes(rawDirectory)
    if (!directory) continue
    const candidate = join(directory, executable)
    if (systemToolFilePathExists(candidate)) return candidate
  }
  return null
}

function computeDetection(id: SystemToolId): SystemToolDetection {
  const platform = getSystemToolPlatform(process.platform)
  const executable = systemToolExecutable(id, platform)
  const configuredPath = getConfiguredSystemToolPath(id)
  const candidates: SystemToolCandidate[] = []
  const fallback = { id, command: executable, configuredPath, candidates } as const

  if (!isSystemToolSupported(id, platform)) {
    return { ...fallback, ok: false, source: 'fallback' }
  }

  // 1) 用户显式配置：填错/被卸载时继续往下回落。
  for (const attempt of expandSystemToolInput(id, configuredPath, platform)) {
    const available = systemToolFilePathExists(attempt)
    candidates.push({ path: attempt, source: 'configured', available })
    if (available) return { ...fallback, ok: true, command: attempt, source: 'configured' }
  }

  // 2) PATH。
  const onPath = findOnPath(executable, platform)
  candidates.push({ path: onPath ?? executable, source: 'path', available: Boolean(onPath) })
  if (onPath) return { ...fallback, ok: true, command: onPath, source: 'path' }

  // 3) 常见安装位置。
  for (const candidatePath of buildSystemToolCandidatePaths(id, platform, process.env)) {
    if (candidates.some((candidate) => candidate.path.toLowerCase() === candidatePath.toLowerCase())) continue
    const available = systemToolFilePathExists(candidatePath)
    candidates.push({ path: candidatePath, source: 'candidate', available })
    if (available) return { ...fallback, ok: true, command: candidatePath, source: 'candidate' }
  }

  return { ...fallback, ok: false, source: 'fallback' }
}

export function detectSystemTool(id: SystemToolId, options?: { refresh?: boolean }): SystemToolDetection {
  if (options?.refresh) detectionCache.delete(id)
  const cached = detectionCache.get(id)
  if (cached) return cached
  const detection = computeDetection(id)
  detectionCache.set(id, detection)
  return detection
}

/** 设置页展示用：按当前平台给出所有有意义的工具状态。 */
export function detectSystemTools(options?: { refresh?: boolean }): SystemToolsDetection {
  const platform = getSystemToolPlatform(process.platform)
  const tools = SYSTEM_TOOL_IDS.filter((id) => isSystemToolSupported(id, platform)).map((id) => detectSystemTool(id, options))
  return { platform: process.platform, tools }
}

/**
 * 实际执行时用的命令：命中绝对路径就用绝对路径，否则回退裸命令名（交给系统 PATH 再试一次）。
 * 这是热路径，结果有缓存。
 */
export function resolveSystemToolCommand(id: SystemToolId): string {
  const detection = detectSystemTool(id)
  return detection.command
}

/** 该工具当前是否可用（配置 / PATH / 常见位置命中其一）。 */
export function hasSystemTool(id: SystemToolId): boolean {
  return detectSystemTool(id).ok
}
