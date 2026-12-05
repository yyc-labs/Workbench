/**
 * 系统工具契约：项目实际依赖的外部可执行文件（pwsh / Windows Terminal / git / ripgrep /
 * LibreOffice / Docker）。共同规则：
 * 1. 用户显式配置的路径优先；
 * 2. 没配置就走自动识别：PATH → 常见安装位置；
 * 3. 配置写错或工具被卸载时自动回退，不让一处笔误把功能锁死。
 *
 * 本文件保持纯数据与纯函数（不读 fs、不读 process），主进程解析器负责落盘探测，
 * renderer 只按需引用类型。
 */

export type SystemToolId = 'pwsh' | 'windows-terminal' | 'git' | 'ripgrep' | 'libreoffice' | 'docker' | 'docker-desktop'

export type SystemToolPlatform = 'win32' | 'darwin' | 'linux'

export type SystemToolSource = 'configured' | 'path' | 'candidate'

export interface SystemToolInstallGuide {
  /** 官方下载 / 安装说明页。 */
  homepage: string
  /** 各平台的安装命令；某平台没有条目 = 没提供该平台的命令。 */
  commands?: Partial<Record<SystemToolPlatform, string>>
}

export interface SystemToolDescriptor {
  id: SystemToolId
  /** Windows 上的可执行文件名（含 .exe）。 */
  windowsExecutable: string
  /** POSIX 上的可执行文件名。 */
  posixExecutable: string
  /** 限定只在某些平台有意义；缺省 = 全平台。 */
  platforms?: readonly SystemToolPlatform[]
  /** 用户可能直接填安装目录：为 true 时目录输入会自动补上可执行文件名。 */
  acceptDirectoryInput?: boolean
  /**
   * 自检用的探测参数（一般是 `--version`）：跑一次看退出码和输出。
   * 缺省表示该工具不适合被拉起（GUI 应用会弹窗、或启动/退出不可靠），自检退化为检查可执行文件存在。
   */
  versionArgs?: readonly string[]
  /** 安装入口：官方下载页 + 按平台的安装命令。 */
  installGuide: SystemToolInstallGuide
}

export interface SystemToolCandidate {
  path: string
  source: SystemToolSource
  /** 该路径实测存在。 */
  available: boolean
}

export interface SystemToolDetection {
  id: SystemToolId
  ok: boolean
  /** 实际生效的命令（命中时是绝对路径，未命中时是交给 PATH 的裸命令名）。 */
  command: string
  source: SystemToolSource | 'fallback'
  /** 用户显式配置的值（归一化后）；未配置为 null。 */
  configuredPath: string | null
  /** 探测过的候选（用户配置、PATH 命中项、常见安装位置）。 */
  candidates: SystemToolCandidate[]
}

export interface SystemToolsDetection {
  platform: string
  tools: SystemToolDetection[]
}

/** version：真的跑一次探测参数；existence：只检查可执行文件存在（GUI 类工具）。 */
export type SystemToolTestMode = 'version' | 'existence'

export type SystemToolTestFailure = 'unsupported' | 'not-found' | 'timeout' | 'exit-code' | 'spawn-error'

export interface SystemToolTestResult {
  id: SystemToolId
  ok: boolean
  mode: SystemToolTestMode
  /** 实际被测试的命令（命中时是绝对路径）。 */
  command: string
  /** 实际传给命令的参数。 */
  args: string[]
  exitCode: number | null
  durationMs: number
  /** 从输出里取到的版本行；existence 模式或没有输出时为 null。 */
  version: string | null
  /** 截断后的输出摘要（stdout + stderr），供界面展示与排查。 */
  output: string | null
  failure: SystemToolTestFailure | null
  /** 失败时的原始错误消息（spawn 失败等）。 */
  message: string | null
}

/** 自检等待上限：正常工具的 `--version` 在毫秒级返回，留足冷启动抽蓄余地。 */
export const SYSTEM_TOOL_TEST_TIMEOUT_MS = 10000

/** 输出摘要与版本行的最大展示长度。 */
export const SYSTEM_TOOL_TEST_OUTPUT_LIMIT = 320

export const SYSTEM_TOOL_DESCRIPTORS: readonly SystemToolDescriptor[] = [
  {
    id: 'pwsh',
    windowsExecutable: 'pwsh.exe',
    posixExecutable: 'pwsh',
    platforms: ['win32'],
    versionArgs: ['--version'],
    installGuide: { homepage: 'https://github.com/PowerShell/PowerShell/releases', commands: { win32: 'winget install --id Microsoft.PowerShell -e' } },
  },
  // Windows Terminal 拉起会开窗口，只验证执行别名存在。
  {
    id: 'windows-terminal',
    windowsExecutable: 'wt.exe',
    posixExecutable: 'wt',
    platforms: ['win32'],
    installGuide: { homepage: 'https://aka.ms/terminal', commands: { win32: 'winget install --id Microsoft.WindowsTerminal -e' } },
  },
  {
    id: 'git',
    windowsExecutable: 'git.exe',
    posixExecutable: 'git',
    versionArgs: ['--version'],
    installGuide: {
      homepage: 'https://git-scm.com/downloads',
      commands: { win32: 'winget install --id Git.Git -e', darwin: 'brew install git', linux: 'sudo apt install git' },
    },
  },
  {
    id: 'ripgrep',
    windowsExecutable: 'rg.exe',
    posixExecutable: 'rg',
    versionArgs: ['--version'],
    installGuide: {
      homepage: 'https://github.com/BurntSushi/ripgrep#installation',
      commands: { win32: 'winget install --id BurntSushi.ripgrep.MSVC -e', darwin: 'brew install ripgrep', linux: 'sudo apt install ripgrep' },
    },
  },
  // soffice 是 GUI 子系统程序：--version 的输出进不了管道，且首启动可能整分钟不退出，只验文件。
  {
    id: 'libreoffice',
    windowsExecutable: 'soffice.exe',
    posixExecutable: 'soffice',
    acceptDirectoryInput: true,
    installGuide: {
      homepage: 'https://www.libreoffice.org/download/download-libreoffice/',
      commands: { win32: 'winget install --id TheDocumentFoundation.LibreOffice -e', darwin: 'brew install --cask libreoffice', linux: 'sudo apt install libreoffice' },
    },
  },
  {
    id: 'docker',
    windowsExecutable: 'docker.exe',
    posixExecutable: 'docker',
    versionArgs: ['--version'],
    installGuide: {
      homepage: 'https://docs.docker.com/engine/install/',
      commands: { win32: 'winget install --id Docker.DockerDesktop -e', darwin: 'brew install --cask docker', linux: 'sudo apt install docker.io' },
    },
  },
  // Docker Desktop 是 GUI 应用，拉起它等于打开窗口，因此只做文件存在性自检。
  {
    id: 'docker-desktop',
    windowsExecutable: 'Docker Desktop.exe',
    posixExecutable: 'docker-desktop',
    platforms: ['win32'],
    acceptDirectoryInput: true,
    installGuide: { homepage: 'https://www.docker.com/products/docker-desktop/', commands: { win32: 'winget install --id Docker.DockerDesktop -e' } },
  },
]

export const SYSTEM_TOOL_IDS: readonly SystemToolId[] = SYSTEM_TOOL_DESCRIPTORS.map((descriptor) => descriptor.id)

export function findSystemToolDescriptor(id: string | undefined): SystemToolDescriptor | undefined {
  if (!id) return undefined
  return SYSTEM_TOOL_DESCRIPTORS.find((descriptor) => descriptor.id === id)
}

export function isSystemToolId(value: unknown): value is SystemToolId {
  return typeof value === 'string' && SYSTEM_TOOL_IDS.includes(value as SystemToolId)
}

/** 把 Node 的 process.platform 归一到本契约使用的三平台。 */
export function getSystemToolPlatform(platform: string): SystemToolPlatform {
  if (platform === 'win32') return 'win32'
  if (platform === 'darwin') return 'darwin'
  return 'linux'
}

/** 该工具在当前平台是否有意义。 */
export function isSystemToolSupported(id: SystemToolId, platform: SystemToolPlatform): boolean {
  const descriptor = findSystemToolDescriptor(id)
  if (!descriptor) return false
  return descriptor.platforms ? descriptor.platforms.includes(platform) : true
}

export function systemToolExecutable(id: SystemToolId, platform: SystemToolPlatform): string {
  const descriptor = findSystemToolDescriptor(id)
  if (!descriptor) return id
  return platform === 'win32' ? descriptor.windowsExecutable : descriptor.posixExecutable
}

/** 该工具的自检方式：能安全跑 `--version` 的走进程探测，GUI 应用只验文件。 */
export function systemToolTestMode(id: SystemToolId): SystemToolTestMode {
  const args = findSystemToolDescriptor(id)?.versionArgs
  return args && args.length > 0 ? 'version' : 'existence'
}

/** 自检参数副本；existence 模式返回空数组。 */
export function systemToolVersionArgs(id: SystemToolId): string[] {
  const args = findSystemToolDescriptor(id)?.versionArgs
  return args ? [...args] : []
}

/** 当前平台的安装入口：官方下载页 + 该平台的安装命令（没有则 null）。 */
export function systemToolInstallGuide(id: SystemToolId, platform: SystemToolPlatform): { homepage: string | null; command: string | null } {
  const guide = findSystemToolDescriptor(id)?.installGuide
  if (!guide) return { homepage: null, command: null }
  return { homepage: guide.homepage, command: guide.commands?.[platform] ?? null }
}

/** 取输出里第一个有内容的行作为版本行（压缩空白并截断）。 */
export function extractSystemToolVersion(raw: string | null | undefined): string | null {
  if (!raw) return null
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.replace(/\s+/g, ' ').trim()
    if (!trimmed) continue
    return trimmed.length > SYSTEM_TOOL_TEST_OUTPUT_LIMIT ? `${trimmed.slice(0, SYSTEM_TOOL_TEST_OUTPUT_LIMIT)}…` : trimmed
  }
  return null
}

/** 把 stdout / stderr 合并成一段可展示的短输出。 */
export function summarizeSystemToolOutput(parts: readonly (string | null | undefined)[]): string | null {
  const merged = parts
    .filter((part): part is string => Boolean(part))
    .join('\n')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!merged) return null
  return merged.length > SYSTEM_TOOL_TEST_OUTPUT_LIMIT ? `${merged.slice(0, SYSTEM_TOOL_TEST_OUTPUT_LIMIT)}…` : merged
}

function joinPaths(platform: SystemToolPlatform, ...parts: string[]): string {
  const separator = platform === 'win32' ? '\\' : '/'
  return parts
    .filter((part) => Boolean(part))
    .map((part, index) => {
      if (index === 0) return platform === 'win32' ? part.replace(/[\\/]+$/, '') : part.replace(/\/+$/, '')
      const trimmed = platform === 'win32' ? part.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '') : part.replace(/^\/+/, '').replace(/\/+$/, '')
      return trimmed
    })
    .join(separator)
}

/**
 * 常见安装位置候选（不依赖 PATH）：覆盖官方安装器默认目录、Store 别名目录、
 * scoop shim、cargo / chocolatey 等常见包管理器位置。
 */
export function buildSystemToolCandidatePaths(id: SystemToolId, platform: SystemToolPlatform, env: Record<string, string | undefined>): string[] {
  const executable = systemToolExecutable(id, platform)

  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] || env['ProgramFiles(X86)'] || 'C:\\Program Files (x86)'
    const localAppData = env.LOCALAPPDATA || ''
    const userProfile = env.USERPROFILE || ''
    const allUsersProfile = env.ProgramData || 'C:\\ProgramData'

    const candidates: string[] = []
    switch (id) {
      case 'pwsh':
        candidates.push(
          joinPaths(platform, programFiles, 'PowerShell', '7', executable),
          joinPaths(platform, programFilesX86, 'PowerShell', '7', executable),
          joinPaths(platform, localAppData, 'Programs', 'PowerShell', '7', executable),
          joinPaths(platform, localAppData, 'Microsoft', 'WindowsApps', executable),
          joinPaths(platform, userProfile, 'scoop', 'shims', executable),
          joinPaths(platform, allUsersProfile, 'chocolatey', 'bin', executable),
        )
        break
      case 'windows-terminal':
        candidates.push(joinPaths(platform, localAppData, 'Microsoft', 'WindowsApps', executable), joinPaths(platform, userProfile, 'scoop', 'shims', executable))
        break
      case 'git':
        candidates.push(
          joinPaths(platform, programFiles, 'Git', 'cmd', executable),
          joinPaths(platform, programFiles, 'Git', 'bin', executable),
          joinPaths(platform, programFiles, 'Git', 'mingw64', 'bin', executable),
          joinPaths(platform, programFilesX86, 'Git', 'cmd', executable),
          joinPaths(platform, localAppData, 'Programs', 'Git', 'cmd', executable),
          joinPaths(platform, userProfile, 'scoop', 'shims', executable),
          joinPaths(platform, allUsersProfile, 'chocolatey', 'bin', executable),
        )
        break
      case 'ripgrep':
        candidates.push(
          joinPaths(platform, userProfile, '.cargo', 'bin', executable),
          joinPaths(platform, localAppData, 'Programs', 'ripgrep', executable),
          joinPaths(platform, programFiles, 'ripgrep', executable),
          joinPaths(platform, userProfile, 'scoop', 'shims', executable),
          joinPaths(platform, allUsersProfile, 'chocolatey', 'bin', executable),
        )
        break
      case 'libreoffice':
        candidates.push(joinPaths(platform, programFiles, 'LibreOffice', 'program', executable), joinPaths(platform, programFilesX86, 'LibreOffice', 'program', executable), joinPaths(platform, localAppData, 'Programs', 'LibreOffice', 'program', executable))
        break
      case 'docker':
        candidates.push(joinPaths(platform, programFiles, 'Docker', 'Docker', 'resources', 'bin', executable), joinPaths(platform, allUsersProfile, 'DockerDesktop', 'version-bin', executable))
        break
      case 'docker-desktop':
        candidates.push(joinPaths(platform, programFiles, 'Docker', 'Docker', 'Docker Desktop.exe'), joinPaths(platform, localAppData, 'Docker', 'Docker Desktop.exe'))
        break
      default:
        break
    }
    return dedupePaths(candidates)
  }

  if (platform === 'darwin') {
    switch (id) {
      case 'libreoffice':
        return ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
      case 'git':
        return dedupePaths(['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'])
      case 'ripgrep':
        return dedupePaths(['/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg'])
      case 'docker':
        return dedupePaths(['/usr/local/bin/docker', '/opt/homebrew/bin/docker', '/Applications/Docker.app/Contents/Resources/bin/docker'])
      case 'pwsh':
        return dedupePaths(['/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh'])
      default:
        return []
    }
  }

  switch (id) {
    case 'libreoffice':
      return dedupePaths(['/usr/bin/soffice', '/usr/lib/libreoffice/program/soffice', '/snap/bin/libreoffice'])
    case 'git':
      return dedupePaths(['/usr/bin/git', '/usr/local/bin/git'])
    case 'ripgrep':
      return dedupePaths(['/usr/bin/rg', '/usr/local/bin/rg'])
    case 'docker':
      return dedupePaths(['/usr/bin/docker', '/snap/bin/docker'])
    case 'pwsh':
      return dedupePaths(['/usr/bin/pwsh', '/usr/local/bin/pwsh', '/snap/bin/pwsh'])
    default:
      return []
  }
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const candidate of paths) {
    if (!candidate) continue
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(candidate)
  }
  return result
}

/** 归一化单条配置：去空白、去粘贴带上的引号，空值表示「自动识别」。 */
export function normalizeSystemToolPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value
    .trim()
    .replace(/^["']+/, '')
    .replace(/["']+$/, '')
    .trim()
  return trimmed || undefined
}

/** 归一化配置表：只保留已知工具 id 与非空值。 */
export function normalizeSystemToolPaths(value: unknown): Partial<Record<SystemToolId, string>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Partial<Record<SystemToolId, string>> = {}
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    if (!isSystemToolId(rawKey)) continue
    const normalized = normalizeSystemToolPath(rawValue)
    if (normalized) result[rawKey] = normalized
  }
  return result
}

/**
 * 用户可能只填了安装目录或漏了后缀：展开成若干尝试顺序。
 * 目录输入会追加「目录/可执行名」，漏后缀会补 .exe（仅 Windows 工具）。
 */
export function expandSystemToolInput(id: SystemToolId, value: unknown, platform: SystemToolPlatform): string[] {
  const normalized = normalizeSystemToolPath(value)
  if (!normalized) return []
  const executable = systemToolExecutable(id, platform)
  const isAbsolute = platform === 'win32' ? /^[a-zA-Z]:[\\/]/.test(normalized) || normalized.startsWith('\\\\') : normalized.startsWith('/')
  const hasSeparator = /[\\/]/.test(normalized)
  const looksLikeFile = platform === 'win32' ? /\.(exe|cmd|bat|com)$/i.test(normalized) : !normalized.endsWith('/') && hasSeparator

  // 裸命令名（如 git、rg、pwsh.exe）原样交给 PATH。
  if (!isAbsolute && !hasSeparator) return [normalized]
  if (looksLikeFile) return [normalized]

  const attempts = [normalized, joinPaths(platform, normalized, executable)]
  return dedupePaths(attempts)
}
