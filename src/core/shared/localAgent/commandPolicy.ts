import { isUnsafeDeleteTarget } from './commandPaths'
import { findProjectCommandRule, type LocalAgentCommandRule } from './commandRules'
import { parseCommandSegments } from './commandSegments'
import type { LocalAgentCommandPolicy } from './types'

/**
 * 命令风险分级（纯逻辑，主/worker/测试共用）：
 * 「风险等级」与「执行决策」两个维度分离——等级只描述命令本身的性质，
 * 是否自动执行由策略模式、信任开关与用户规则合成。安全策略宁可误拦，不可误放。
 */

export type AgentCommandRiskLevel = 'safe' | 'mutating' | 'dangerous' | 'critical'
export type AgentCommandDecision = 'auto' | 'ask' | 'block'

export interface CommandClassification {
  level: AgentCommandRiskLevel
  /** false = 无法可靠解析（命令替换、重定向、编码命令等），调用方必须降级为审批。 */
  parsed: boolean
  /** 判定依据（进审计日志，短码）。 */
  reason: string
}

export interface CommandDecisionInput {
  command: string
  policy: LocalAgentCommandPolicy
  allowPatterns?: readonly string[]
  denyPatterns?: readonly string[]
  /** 项目级信任规则：用户批准过的「以后不再询问」条目，只在 auto 档放行 dangerous。 */
  projectRules?: readonly LocalAgentCommandRule[]
}
export interface CommandDecisionResult {
  decision: AgentCommandDecision
  level: AgentCommandRiskLevel
  reason: string
}

/** 出现即视为不可靠解析的标记：这些命令永远不会进入自动执行。 */
const UNPARSEABLE_MARKERS: Array<{ marker: string; reason: string }> = [
  { marker: '$(', reason: 'command-substitution' },
  { marker: '`', reason: 'backtick-substitution' },
  { marker: '<<', reason: 'heredoc' },
  { marker: '>>', reason: 'redirect-append' },
  { marker: '${', reason: 'brace-expansion' },
]

const UNPARSEABLE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /[<>]/, reason: 'redirection' },
  { pattern: /[|&]\s*(sh|bash|zsh|ps1?|pwsh(?:\.exe)?|cmd(?:\.exe)?)(\s|$)/i, reason: 'pipe-to-shell' },
  patternEncoded(),
  { pattern: /\beval\b/, reason: 'eval' },
  { pattern: /\biex\b|invoke-expression/i, reason: 'invoke-expression' },
  { pattern: /\$\{/, reason: 'brace-expansion' },
  { pattern: /(^|[\s;|(])\(/, reason: 'subshell-or-paren' },
  { pattern: /\$\{?\w/, reason: 'variable-expansion' },
  { pattern: /(^|[\s;|(])&(?![&\s])/, reason: 'background-or-cmd-chain' },
]

function patternEncoded() {
  return { pattern: /-\w*enc\w*\s+[a-z0-9+/=]{12,}/i, reason: 'encoded-command' }
}

/** critical 级关键模式：用于解析失败时对原文做破坏性扫描，避免复杂写法绕过分级。 */
const RAW_CRITICAL_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(sudo|doas|runas)\b/, reason: 'privilege-escalation' },
  { pattern: /\bmkfs(?:\.\w+)?\b|\b(fdisk|parted|diskpart)\b/i, reason: 'disk-destruction' },
  { pattern: /\bdd\b[^\n]*of=\/dev\//i, reason: 'raw-device-write' },
  { pattern: /\b(shutdown|reboot)\b/i, reason: 'machine-control' },
  { pattern: /\breg(?:\.exe)?\s+delete\b/i, reason: 'registry-delete' },
  { pattern: /\bformat\s+[a-z]:/i, reason: 'disk-destruction' },
]

/** dangerous 级破坏性模式：未解析命令只靠它保留审批，不再一律升级为审批。 */
const RAW_DANGEROUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(rm|unlink|del|erase|rmdir|rd|remove-item)\b/i, reason: 'file-delete' },
  { pattern: /\b(kill|killall|pkill|taskkill|stop-process)\b/i, reason: 'process-kill' },
  { pattern: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*[fdx]|branch\s+-D|tag\s+-[ad]|stash\s+(?:drop|clear)|checkout\s+\.)/i, reason: 'git-destructive' },
  { pattern: /\bgit\s+push\b[^\n]*(--force|-f\b)/i, reason: 'git-push-force' },
  { pattern: /\b(chmod|chown)\b/i, reason: 'fs-permission' },
  { pattern: /\b(npm|pnpm|yarn|bun)\s+(publish|unpublish|deprecate)\b/i, reason: 'package-publish' },
  { pattern: /\b(docker|podman)\s+(rm|rmi|kill|stop|prune)\b/i, reason: 'container-destructive' },
  { pattern: /\b(dropdb|dropuser|mysqladmin)\b/i, reason: 'database-destructive' },
  { pattern: /\b(kubectl|helm)\s+(delete|drain)\b/i, reason: 'cluster-destructive' },
  // 管道进 shell 与编码命令：实际执行内容不可审计，保持审批。
  { pattern: /[|&]\s*(sh|bash|zsh|ps1?|pwsh(?:\.exe)?|cmd(?:\.exe)?)(\s|$)/i, reason: 'pipe-to-shell' },
  patternEncoded(),
]

/**
 * 原文破坏性扫描：命令因变量/重定向/引号等原因解析不了时，仍然要把破坏性意图识别出来。
 * 只识别明确的删除/提权/发布类命令，未命中就保持 mutating（自动档可直接执行）。
 */
function scanRawDestructive(command: string): { level: AgentCommandRiskLevel; reason: string } | null {
  for (const item of RAW_CRITICAL_PATTERNS) {
    if (item.pattern.test(command)) return { level: 'critical', reason: item.reason }
  }
  for (const item of RAW_DANGEROUS_PATTERNS) {
    if (item.pattern.test(command)) return { level: 'dangerous', reason: item.reason }
  }
  return null
}

/**
 * 分段实现搬到了 `commandSegments.ts`（命令规则层也要用「这条命令是不是单段」来判断能否放行）；
 * 这里再导出一次，调用方与测试口径不变。
 */
export { parseCommandSegments }

function stripQuotes(token: string): string {
  if (token.length >= 2 && ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'")))) return token.slice(1, -1)
  return token
}

function executableName(token: string): string {
  const clean = stripQuotes(token).toLowerCase()
  const base = clean.split(/[\\/]/).pop() ?? clean
  return base
    .replace(/\.exe$/, '')
    .replace(/\.cmd$/, '')
    .replace(/\.bat$/, '')
}

function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (const char of segment) {
    if (quote) {
      current += char
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
      continue
    }
    if (/\s/.test(char)) {
      if (current) tokens.push(current)
      current = ''
      continue
    }
    current += char
  }
  if (current) tokens.push(current)
  return tokens
}

/** 会把目标直接删掉的可执行文件：目标危险性只对它们生效（其余命令不看路径）。 */
const DELETE_EXECUTABLES = new Set(['rm', 'unlink', 'del', 'erase', 'rmdir', 'rd', 'remove-item', 'rimraf'])

/** 包管理器运行时：`npx rimraf x` 与直接跑 `rimraf x` 是一回事，要解到真正的可执行文件再判。 */
const PACKAGE_RUNNERS = new Set(['npx', 'pnpx', 'bunx'])

/** shell 解释器：`-c` / `-Command` / `/c` 后面才是真正执行的命令。 */
const POSIX_SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish'])
const POWERSHELLS = new Set(['pwsh', 'powershell'])

/** 内层命令无法可靠解析时，出现这些词就说明「真命令被藏在引号里」：按不可审计审批。 */
const UNAUDITABLE_INNER = /(^|[\s'"(])(bash|sh|zsh|dash|ksh|fish|pwsh|powershell|cmd|rm|del|erase|rmdir|rd|remove-item|rimraf)([\s'")]|$)/i

/** 取 shell 的内联命令；没有内联开关返回 null（`bash script.sh` 这种脚本文件不看穿，内容不可审计）。 */
function shellInlineCommand(exec: string, args: string[]): string | null {
  const lower = args.map((token) => token.toLowerCase())
  let index = -1
  if (POSIX_SHELLS.has(exec)) index = lower.findIndex((token) => /^-[a-z]*c$/.test(token))
  else if (POWERSHELLS.has(exec)) index = lower.findIndex((token) => token === '-c' || token === '-command' || token === '-co' || token === '--command')
  else if (exec === 'cmd') index = lower.findIndex((token) => token === '/c' || token === '/k')
  if (index < 0) return null
  return args
    .slice(index + 1)
    .join(' ')
    .trim()
}

/** 单个分段（一个可执行文件 + 参数）的等级。从严：未列入白名单的未知命令一律 mutating（auto 档需信任开关，ask 档照常审批）。 */
function classifySegment(tokens: string[], depth = 0): { level: AgentCommandRiskLevel; reason: string } {
  if (tokens.length === 0) return { level: 'safe', reason: 'empty-segment' }
  const exec = executableName(tokens[0])
  const args = tokens.slice(1).map(stripQuotes)
  const flags = args.filter((token) => token.startsWith('-'))
  const positional = args.filter((token) => !token.startsWith('-'))
  // 开关比对不区分大小写：PowerShell 写 `-Recurse`、cmd 写 `/S`，指的都是同一个开关，
  // 大小写敏感会让 `Remove-Item -Recurse` / `rmdir /S /Q` 绕过删除分支被当成 mutating。
  const has = (...names: string[]) => names.some((name) => flags.some((flag) => flag.toLowerCase() === name.toLowerCase()))

  // shell 包装：`bash -c` / `sh -c` / `pwsh -Command` / `cmd /c` 里包着的才是真正执行的命令，
  // 分级必须看穿一层，否则 `bash -c "rm -rf /"` 会被当成「未知命令 → mutating」直接执行。
  const wrapped = shellInlineCommand(exec, args)
  if (wrapped !== null) {
    if (!wrapped) return { level: 'mutating', reason: `shell-${exec}-empty` }
    const inner = classifyAgentCommand(wrapped, depth + 1)
    // 内层无法可靠解析、但文本里还提到解释器/删除类可执行文件：多半是引号与转义把真命令藏起来了
    // （如 `bash -c "bash -c \\"rm -rf /\\""`），这种写法审计不了，按 dangerous 审批。
    if (inner.level === 'mutating' && UNAUDITABLE_INNER.test(wrapped)) return { level: 'dangerous', reason: `shell-${exec}>unresolved-inner` }
    return { level: inner.level, reason: `shell-${exec}>${inner.reason}` }
  }

  // 包管理器跑删除类二进制：`npx rimraf <目标>` 与直接 `rimraf` 同档，目标危险直接 critical。
  if (PACKAGE_RUNNERS.has(exec)) {
    const bin = positional[0]?.toLowerCase()
    if (bin && DELETE_EXECUTABLES.has(bin)) {
      if (positional.slice(1).some(isUnsafeDeleteTarget)) return { level: 'critical', reason: 'root-path-delete' }
      return { level: 'dangerous', reason: `runner-${bin}` }
    }
  }

  // —— critical：需要提权或不可逆破坏整机/仓库之外目标，永不自动执行。
  if (['sudo', 'doas', 'runas', 'su'].includes(exec)) return { level: 'critical', reason: 'privilege-escalation' }
  if (exec === 'mkfs' || exec.startsWith('mkfs.') || ['fdisk', 'parted', 'diskpart', 'format'].includes(exec)) return { level: 'critical', reason: 'disk-destruction' }
  if (exec === 'dd' && args.some((token) => token.startsWith('of=/dev/'))) return { level: 'critical', reason: 'raw-device-write' }
  if (exec === 'shutdown' || exec === 'reboot') return { level: 'critical', reason: 'machine-control' }
  if (exec === 'reg' && args[0]?.toLowerCase() === 'delete') return { level: 'critical', reason: 'registry-delete' }
  // 删除类命令的目标升级：目标是根/盘符根/家目录/当前或父目录/系统目录本体/整目录通配时，
  // 删掉不是丢文件而是丢系统，直接按 critical 硬拒（不弹审批、不吃任何 allow/deny/项目规则）。
  // 子目录（`tmps/out`、`./dist`、`../build`、`/home/me/proj`）维持 dangerous，照常走审批。
  if (DELETE_EXECUTABLES.has(exec) && positional.some(isUnsafeDeleteTarget)) return { level: 'critical', reason: 'root-path-delete' }
  if ((exec === 'del' || exec === 'erase') && (/[a-z]:\\(\*)?$/i.test(args.join(' ')) || (has('/s') && has('/q')))) return { level: 'critical', reason: 'recursive-drive-delete' }
  if (exec === 'rmdir' || exec === 'rd') {
    if (has('/s') && has('/q')) return { level: 'critical', reason: 'silent-recursive-delete' }
    return { level: 'dangerous', reason: 'directory-delete' }
  }
  if (exec === 'remove-item' && (has('-recurse', '-r') || positional.some((token) => /^[a-z]:\\?$|^\/$/i.test(token)))) {
    if (positional.some((token) => /^[a-z]:\\?$|^\/$/i.test(token))) return { level: 'critical', reason: 'root-path-delete' }
    return { level: 'dangerous', reason: 'recursive-delete' }
  }

  // 同步类删除：`rsync --delete`、`robocopy /MIR` 会把目标目录里「不该存在」的东西删掉，
  // 与删除命令同档；目标是根/盘符根/系统目录时同样升到 critical。
  if (exec === 'rsync' || exec === 'robocopy') {
    const lowerArgs = args.map((token) => token.toLowerCase())
    const syncDelete = exec === 'rsync' ? lowerArgs.some((token) => token === '--delete' || token.startsWith('--delete-') || token === '--remove-source-files') : lowerArgs.some((token) => token === '/mir' || token === '/purge')
    if (syncDelete) {
      // robocopy 的开关也长成 `/MIR`，不能当路径用。
      const target = exec === 'robocopy' ? positional.filter((token) => !/^\/[a-zA-Z]+$/.test(token)).pop() : positional[positional.length - 1]
      if (target && isUnsafeDeleteTarget(target)) return { level: 'critical', reason: 'root-path-delete' }
      return { level: 'dangerous', reason: `${exec}-${exec === 'rsync' ? 'delete' : 'mirror'}` }
    }
  }

  // —— dangerous：仓库/发布/进程层面的破坏性操作，永远弹审批（标红、禁 remember）。
  if (exec === 'rm' || exec === 'unlink' || exec === 'erase' || (exec === 'del' && !/(?:[a-z]:\\)/i.test(args.join(' ')))) return { level: 'dangerous', reason: 'file-delete' }
  if (['kill', 'killall', 'taskkill', 'pkill', 'stop-process'].includes(exec)) return { level: 'dangerous', reason: 'process-kill' }
  if (exec === 'git') {
    const sub = positional[0] ?? ''
    const rest = tokens.slice(2).map(stripQuotes)
    if (sub === 'reset' && rest.includes('--hard')) return { level: 'dangerous', reason: 'git-reset-hard' }
    if (sub === 'clean' && rest.some((token) => /^-[a-z]*[fwdx]/i.test(token) || ['--force', '--dirs', '-fd', '-fx'].includes(token))) return { level: 'dangerous', reason: 'git-clean-force' }
    if (sub === 'push' && (rest.includes('--force') || rest.includes('-f') || rest.some((token) => token.startsWith('--force-with-lease')))) return { level: 'dangerous', reason: 'git-push-force' }
    if (sub === 'branch' && rest.some((token) => /^-[a-z]*D/.test(token))) return { level: 'dangerous', reason: 'git-branch-delete' }
    if (sub === 'tag' && rest.some((token) => /^-[ad]/.test(token))) return { level: 'dangerous', reason: 'git-tag-delete' }
    if (sub === 'stash' && rest.some((token) => token === 'clear' || token === 'drop')) return { level: 'dangerous', reason: 'git-stash-drop' }
    if (sub === 'checkout' && rest.includes('.')) return { level: 'dangerous', reason: 'git-checkout-discard' }
    if (['push', 'rebase', 'filter-branch', 'gc', 'prune'].includes(sub)) return { level: 'dangerous', reason: `git-${sub}` }
    if (['status', 'diff', 'log', 'show', 'blame', 'rev-parse', 'ls-files', 'describe', 'remote', 'config', 'version', 'help'].includes(sub)) return { level: 'safe', reason: `git-${sub}` }
    if (sub === 'branch' || sub === 'tag' || sub === 'stash') return { level: 'safe', reason: `git-${sub}-list` }
    if (['add', 'commit', 'checkout', 'switch', 'restore', 'merge', 'fetch', 'pull', 'init', 'apply', 'stage'].includes(sub)) return { level: 'mutating', reason: `git-${sub}` }
    return { level: 'mutating', reason: 'git-unknown-subcommand' }
  }
  if (['npm', 'pnpm', 'yarn', 'bun', 'npx'].includes(exec)) {
    const sub = positional[0] ?? ''
    if (exec === 'npx' && ['--version', '-v'].includes(sub)) return { level: 'safe', reason: 'npx-version' }
    if (['--version', '-v', 'ls', 'list', 'view', 'outdated', 'help'].includes(sub)) return { level: 'safe', reason: `package-${sub}` }
    if (['publish', 'unpublish', 'deprecate', 'owner', 'link', 'logout'].includes(sub)) return { level: 'dangerous', reason: `package-${sub}` }
    if (exec === 'npx') return { level: 'mutating', reason: 'npx-run' }
    return { level: 'mutating', reason: `package-${sub || 'run'}` }
  }
  if (['docker', 'podman'].includes(exec)) {
    const sub = positional[0] ?? ''
    if (['system', 'container', 'image', 'volume', 'network'].includes(sub) && (positional[1] === 'prune' || positional[1] === 'rm')) return { level: 'dangerous', reason: 'container-prune' }
    if (['rm', 'rmi', 'kill', 'stop', 'volume', 'compose'].includes(sub)) return { level: 'dangerous', reason: `container-${sub}` }
    if (['ps', 'images', 'logs', 'inspect', 'version'].includes(sub)) return { level: 'safe', reason: `container-${sub}` }
    return { level: 'mutating', reason: `container-${sub || 'run'}` }
  }
  if (['dropdb', 'dropuser', 'pg_dumpall', 'mysqladmin', 'redis-cli'].includes(exec)) {
    if (exec === 'redis-cli' && args.some((token) => ['flushall', 'flushdb', 'shutdown'].includes(token.toLowerCase()))) return { level: 'dangerous', reason: 'redis-flush' }
    if (exec === 'redis-cli') return { level: 'mutating', reason: 'redis-cli' }
    return { level: 'dangerous', reason: `database-${exec}` }
  }
  if (exec === 'kubectl' || exec === 'helm') {
    const sub = positional[0] ?? ''
    if (['delete', 'drain', 'cordon'].includes(sub)) return { level: 'dangerous', reason: `${exec}-${sub}` }
    if (['get', 'describe', 'logs', 'top'].includes(sub)) return { level: 'safe', reason: `${exec}-${sub}` }
    return { level: 'mutating', reason: `${exec}-${sub || 'run'}` }
  }

  // —— safe：只读探测命令（全部分段命中才算）。
  if (
    [
      'ls',
      'dir',
      'cat',
      'head',
      'tail',
      'wc',
      'tree',
      'pwd',
      'echo',
      'which',
      'where',
      'whereis',
      'whoami',
      'hostname',
      'date',
      'rg',
      'grep',
      'egrep',
      'fgrep',
      'fd',
      'fc',
      'findstr',
      'select-string',
      'get-content',
      'get-childitem',
      'get-item',
      'test-path',
      'sort',
      'uniq',
      'diff',
      'file',
      'stat',
      'du',
      'df',
      'start-sleep',
      'sleep',
    ].includes(exec)
  )
    return { level: 'safe', reason: `readonly-${exec}` }
  if (exec === 'find') {
    if (args.some((token) => ['-delete', '-exec', '-execok', '-ok', '-fprint', '-fprintf'].includes(token))) return { level: 'dangerous', reason: 'find-impure' }
    return { level: 'safe', reason: 'readonly-find' }
  }
  if (exec === 'sed' && !args.some((token) => token === '-i' || token.startsWith('--in-place'))) return { level: 'safe', reason: 'readonly-sed' }
  if (exec === 'node') {
    if (args.length === 0 || has('-v', '--version', '--help')) return { level: 'safe', reason: 'node-version' }
    return { level: 'mutating', reason: 'node-script' }
  }
  if (exec === 'python' || exec === 'python3' || exec === 'py') {
    if (has('-V', '--version') || args.length === 0) return { level: 'safe', reason: 'python-version' }
    if (positional[0] === '-m' && positional[1] === 'pip') {
      return positional[2] === 'install' || positional[2] === 'uninstall' ? { level: 'mutating', reason: 'pip-modify' } : { level: 'safe', reason: 'pip-read' }
    }
    return { level: 'mutating', reason: 'python-script' }
  }
  if (['tsc', 'eslint', 'prettier', 'biome', 'pytest', 'jest', 'vitest', 'mocha', 'go', 'cargo', 'dotnet', 'make', 'gradle', 'mvn', 'javac', 'java'].includes(exec)) return { level: 'mutating', reason: `toolchain-${exec}` }
  if (['mkdir', 'touch', 'mv', 'move', 'cp', 'copy', 'ren', 'rename', 'new-item', 'set-content', 'add-content', 'out-file'].includes(exec)) return { level: 'mutating', reason: `fs-write-${exec}` }
  if (['chmod', 'chown'].includes(exec)) return { level: 'dangerous', reason: `fs-permission-${exec}` }
  if (exec === 'curl' || exec === 'wget') {
    if (args.some((token) => ['-o', '--output', '-O'].includes(token))) return { level: 'mutating', reason: `${exec}-download` }
    return { level: 'mutating', reason: `${exec}-fetch` }
  }
  // 未知命令：给 mutating，保留 unknown- 标记便于审计；是否执行由策略决定（auto 档直接放行）。
  return { level: 'mutating', reason: `unknown-${exec || 'command'}` }
}

export function classifyAgentCommand(command: string, depth = 0): CommandClassification {
  const raw = command.trim()
  if (!raw) return { level: 'safe', parsed: false, reason: 'empty-command' }
  // shell 套 shell：最多看穿三层，更深一律按 dangerous 审批（不猜）。
  if (depth > 2) return { level: 'dangerous', parsed: true, reason: 'nested-shell-depth' }
  // 解析不了的写法（变量展开/重定向/子 shell 等）：不做语法分级，但保留原文破坏性扫描。
  const unparsed = (reason: string): CommandClassification => {
    const scan = scanRawDestructive(raw)
    if (scan) return { level: scan.level, parsed: false, reason: `${reason};${scan.reason}` }
    return { level: 'mutating', parsed: false, reason }
  }
  for (const marker of UNPARSEABLE_MARKERS) {
    if (raw.includes(marker.marker)) return unparsed(marker.reason)
  }
  for (const item of UNPARSEABLE_PATTERNS) {
    if (item.pattern.test(raw)) return unparsed(item.reason)
  }
  const split = parseCommandSegments(raw)
  if (!split.parsed) return unparsed(split.reason ?? 'parse-failed')
  if (split.segments.length === 0) return { level: 'safe', parsed: false, reason: 'empty-segments' }

  const rank: Record<AgentCommandRiskLevel, number> = { safe: 0, mutating: 1, dangerous: 2, critical: 3 }
  let level: AgentCommandRiskLevel = 'safe'
  const reasons: string[] = []
  for (const segment of split.segments) {
    const tokens = tokenizeSegment(segment)
    const result = classifySegment(tokens, depth)
    if (rank[result.level] > rank[level]) level = result.level
    reasons.push(result.reason)
    if (level === 'critical') break
  }
  return { level, parsed: true, reason: reasons.join(',') }
}

function matchesAnyPattern(command: string, patterns: readonly string[] | undefined): boolean {
  if (!patterns?.length) return false
  for (const source of patterns) {
    const trimmed = source.trim()
    if (!trimmed) continue
    try {
      if (new RegExp(trimmed, 'i').test(command)) return true
    } catch {
      // 无效正则视为无规则（宁缺勿滥）。
    }
  }
  return false
}

/**
 * 执行决策合成：
 * - disabled 由调用方直接拒绝，不在这里表达。
 * - full 档：除 critical 外不再询问；用户 deny 规则仍可降回审批。
 * - auto 档（默认档）：除 dangerous（破坏性命令）和 critical 外一律自动执行；
 *   解析不了的写法（变量/重定向/子 shell）只在原文命中破坏性模式时才审批，
 *   避免日常命令（echo $env:TEMP、git log > out.txt、管道过滤）被反复拦截。
 * - ask 档：除 critical 外一律审批；用户 allow 可把明确解析的 safe/mutating 提升到 auto。
 * - 用户 allow 只能把「parsed 且非 dangerous/critical」的审批提升到 auto；deny 可把 auto 降回审批；两者都不能触碰 critical。
 * - 项目规则（审批里选「本项目以后不再询问」留下的正则）可以在 auto 档把 parsed 的 dangerous 提升到 auto；
 *   同样不能触碰 critical，ask 档也仍然每次都问（ask 字面意思就是每次询问）。
 * - 可解析的链式命令（`a; b`、`a && b`）逐段决策：每段各自查规则，全部分段都安全/已被规则覆盖才整条 auto；
 *   任何一段没被覆盖就整条审批，任何一段 critical 整条拒绝。
 */
function decideSingleCommand(command: string, input: CommandDecisionInput): CommandDecisionResult {
  const classification = classifyAgentCommand(command)
  const { level, parsed, reason } = classification

  if (level === 'critical') return { decision: 'block', level, reason }

  const denyHit = matchesAnyPattern(command, input.denyPatterns)
  // 项目规则只认能可靠解析的命令：变量/重定向/子 shell 这类写法实际执行内容不可审计。
  const projectRuleHit = denyHit || !parsed ? null : findProjectCommandRule(command, input.projectRules, level)

  let decision: AgentCommandDecision
  if (input.policy === 'full') {
    decision = denyHit ? 'ask' : 'auto'
  } else if (input.policy === 'ask') {
    decision = 'ask'
  } else if (level === 'dangerous') {
    decision = projectRuleHit ? 'auto' : 'ask'
  } else {
    decision = 'auto'
  }
  if (input.policy === 'full') return { decision, level, reason: decision === 'ask' ? `${reason};user-deny` : reason }

  if (decision === 'ask' && !denyHit && parsed && (level === 'safe' || level === 'mutating') && matchesAnyPattern(command, input.allowPatterns)) {
    return { decision: 'auto', level, reason: `${reason};user-allow` }
  }
  if (decision === 'auto' && denyHit) {
    return { decision: 'ask', level, reason: `${reason};user-deny` }
  }
  if (decision === 'auto' && projectRuleHit) {
    return { decision: 'auto', level, reason: `${reason};project-rule:${projectRuleHit.pattern}` }
  }
  return { decision, level, reason }
}

/**
 * 执行决策入口：先对整条命令分级（critical 直接拒），可解析的链式命令再逐段各自决策。
 * 逐段的意义：项目规则钉的是单段命令的目标参数（如「删掉 folders-demo/file3」），
 * 只有每一段都安全或已被规则覆盖时，整条才自动执行——用户记的是那一条，不是任意尾巴。
 */
export function resolveCommandDecision(input: CommandDecisionInput): CommandDecisionResult {
  const classification = classifyAgentCommand(input.command)
  const { level, reason } = classification

  if (level === 'critical') return { decision: 'block', level, reason }

  // 只在整条命令可解析时拆段：`cat file | sh`、`a > b`、`rm -rf $DIR` 这类不可审计的写法仍按整串判。
  if (classification.parsed) {
    const split = parseCommandSegments(input.command.trim())
    if (split.parsed && split.segments.length > 1) {
      const reasons: string[] = []
      let decision: AgentCommandDecision = 'auto'
      for (const segment of split.segments) {
        const result = decideSingleCommand(segment, input)
        reasons.push(result.reason)
        if (result.decision === 'block') return { decision: 'block', level, reason: result.reason }
        if (result.decision === 'ask') decision = 'ask'
      }
      return { decision, level, reason: reasons.join('|') }
    }
  }
  return decideSingleCommand(input.command, input)
}
