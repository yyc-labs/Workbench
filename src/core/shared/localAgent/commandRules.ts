import { isUnsafeDeleteTarget } from './commandPaths'
import type { AgentCommandRiskLevel } from './commandPolicy'
import { parseCommandSegments } from './commandSegments'

/**
 * 项目级命令信任规则（纯逻辑，主/worker/renderer/测试共用）：
 * 用户在某次审批里选择「本项目以后不再询问」时，落一条正则规则到项目目录，
 * 之后同一项目内命中规则的命令不再弹审批。规则只能放行到记录时的风险等级，
 * critical 永不参与匹配（安全策略仍宁可误拦）。
 *
 * 规则钉的是「可执行文件 + 目标参数」（如删除类命令会把 `tmps/out-dbg` 这个目标写进正则），
 * 不是命令前缀：只免问同一个目标，换个路径照问；链式命令（`a; b`、`a && b`）整串不参与匹配。
 */

/** 项目内规则文件所在目录（与 .yworkbench/run-tasks.json、requirements 同一套约定）。 */
export const PROJECT_COMMAND_RULES_DIR = '.yworkbench/local-agent'
export const PROJECT_COMMAND_RULES_FILE_NAME = 'command-rules.json'
export const PROJECT_COMMAND_RULES_VERSION = 1
/** 单个项目保留的规则条数上限：规则是「常问命令」的收口，不是命令白名单仓库。 */
export const MAX_PROJECT_COMMAND_RULES = 40
export const MAX_COMMAND_RULE_PATTERN_LENGTH = 160

/** 规则允许放行到的最高等级：critical 不可配置、不可记忆。 */
export type CommandRuleRiskLevel = Exclude<AgentCommandRiskLevel, 'critical'>

export interface LocalAgentCommandRule {
  /** 正则源码（按 i 标志匹配整条命令）。 */
  pattern: string
  /** 记录该规则时的命令风险等级：只对同级或更低级的命令生效。 */
  level: CommandRuleRiskLevel
  /** 用户当时批准的原命令，仅用于界面展示，不参与匹配。 */
  sample: string
  createdAt: number
}

/** 落盘的规则文件结构。 */
export interface ProjectCommandRulesFile {
  version: number
  updatedAt: number
  rules: LocalAgentCommandRule[]
}

/** 审批卡/会话建议卡里的候选规则（未保存前只是建议）。 */
export interface LocalAgentCommandSuggestion {
  command: string
  cwd: string
  pattern: string
}

const RISK_RANK: Record<AgentCommandRiskLevel, number> = { safe: 0, mutating: 1, dangerous: 2, critical: 3 }

function isRuleRiskLevel(value: unknown): value is CommandRuleRiskLevel {
  return value === 'safe' || value === 'mutating' || value === 'dangerous'
}

/** 正则可用性校验：能编译、长度可控、整串锚定，且不是「放行一切」的空壳模式。 */
export function isValidCommandRulePattern(pattern: string): boolean {
  const trimmed = pattern.trim()
  if (!trimmed || trimmed.length > MAX_COMMAND_RULE_PATTERN_LENGTH) return false
  // 必须整串锚定（以 `$` 结尾）：规则放行的是「这一条命令」，不是「以它开头的任意命令」——
  // 少了这个锚点，`^rm\s+-rf\b` 这种老式前缀写法会把 `rm -rf /` 一起放行。
  if (!trimmed.endsWith('$')) return false
  // 只有元字符/空白、没有实际命令特征的模式（如 . 、.* 、^.*$ ）等价于全部放行。
  if (!/[a-z0-9]/i.test(trimmed.replace(/\\(.)/g, '$1'))) return false
  try {
    new RegExp(trimmed, 'i')
  } catch {
    return false
  }
  return true
}

/**
 * 命令是否为「不能记忆」的形态：多段（`;` `&&` `||` 换行 管道）或无法分段（引号不闭合）。
 * 规则只钉单段命令的目标参数，拿它放行整串等于给「危险命令 + 任意尾巴」发通行证。
 */
export function hasMultipleCommandSegments(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return true
  const split = parseCommandSegments(trimmed)
  return !split.parsed || split.segments.length !== 1
}

/** 规则是否覆盖该等级：规则记录的是 dangerous 时才放行 dangerous，critical 永远不覆盖。 */
export function commandRuleCoversLevel(rule: LocalAgentCommandRule, level: AgentCommandRiskLevel): boolean {
  if (level === 'critical') return false
  return RISK_RANK[rule.level] >= RISK_RANK[level]
}

/** 在规则集合里找第一条同时满足「等级覆盖」与「正则命中」的规则。 */
export function findProjectCommandRule(command: string, rules: readonly LocalAgentCommandRule[] | undefined, level: AgentCommandRiskLevel): LocalAgentCommandRule | null {
  if (!rules?.length) return null
  // 链式与非单段命令永不用项目规则放行：规则钉的是单个目标，放行整串等于连尾巴一起批准。
  if (hasMultipleCommandSegments(command)) return null
  for (const rule of rules) {
    if (!commandRuleCoversLevel(rule, level)) continue
    try {
      if (new RegExp(rule.pattern, 'i').test(command)) return rule
    } catch {
      // 无效规则视为不存在（宁缺勿滥）。
    }
  }
  return null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 简单分词：按空白切分并去掉首尾成对引号，够用于「可执行文件 + 前置开关」的前缀提取。 */
function splitCommandTokens(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (const char of command.trim()) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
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

/** 开关位在规则里允许任意出现、任意顺序：`rm -rf x` 与 `rm -r -f x` 是同一件事。 */
const FLAG_SOURCE = '(?:\\s+-{1,2}[A-Za-z][\\w\\-.=/@:]*)'

/**
 * 从一条已批准的命令推导建议规则：钉住「可执行文件 + 目标参数」，开关位放开。
 * 例：`rm -rf tmps/out-dbg` → 以 `rm` 开头、目标固定为 `tmps/out-dbg`、到结尾为止的写法才算命中；
 * `git push --force origin main` → 钉住 `git push` 与 `origin`、`main` 两个目标。
 * 目标：同一目标的同类动作免问，换个路径必问（删除类命令记的是路径，不是一个宽泛前缀）。
 * 多段命令、删根/删盘类目标与过长规则一律返回空串（调用方据此不提供记忆），宁可多问一次。
 */
export function suggestCommandRulePattern(command: string): string {
  // 多段命令不在审批卡上记忆，候选由主进程拆段后逐段推导。
  if (hasMultipleCommandSegments(command)) return ''
  const tokens = splitCommandTokens(command)
  if (tokens.length === 0) return ''
  const head = [tokens[0]]
  const targets: string[] = []
  let subcommandUsed = false
  let positionalSeen = false
  for (const token of tokens.slice(1)) {
    if (/^-{1,2}[A-Za-z]/.test(token)) {
      // 开关不进正则（由 FLAG_SOURCE 统一放行）；一旦出现开关，后续裸词就都是目标参数。
      positionalSeen = true
      continue
    }
    // 子命令位（git push、npm run）：只在还没出现开关前收一个，别把 remote/分支名写进规则。
    if (!positionalSeen && !subcommandUsed && /^[A-Za-z][A-Za-z0-9-]*$/.test(token)) {
      head.push(token)
      subcommandUsed = true
      continue
    }
    positionalSeen = true
    if (!targets.includes(token)) targets.push(token)
  }
  if (targets.some(isUnsafeDeleteTarget)) return ''
  const headSource = head.map(escapeRegExp).join('\\s+')
  const pattern = targets.length === 0 ? `^${headSource}${FLAG_SOURCE}*$` : `^${headSource}(?:${FLAG_SOURCE}|${targets.map((target) => `\\s+${escapeRegExp(target)}`).join('|')})+$`
  return pattern.length <= MAX_COMMAND_RULE_PATTERN_LENGTH ? pattern : ''
}

/** 归一化规则列表：逐条剔除非法项、按 pattern 去重、截断到上限；顺序按加入时间保留。 */
export function normalizeCommandRules(value: unknown, limit: number = MAX_PROJECT_COMMAND_RULES): LocalAgentCommandRule[] {
  if (!Array.isArray(value)) return []
  const rules: LocalAgentCommandRule[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const record = entry as Record<string, unknown>
    const pattern = typeof record.pattern === 'string' ? record.pattern.trim() : ''
    if (!isValidCommandRulePattern(pattern)) continue
    const key = pattern.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    rules.push({
      pattern,
      level: isRuleRiskLevel(record.level) ? record.level : 'dangerous',
      sample: typeof record.sample === 'string' ? record.sample.trim().slice(0, 500) : '',
      createdAt: typeof record.createdAt === 'number' && Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
    })
    if (rules.length >= limit) break
  }
  return rules
}
