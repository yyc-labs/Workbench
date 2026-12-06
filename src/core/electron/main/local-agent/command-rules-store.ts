import * as fs from 'node:fs'
import * as path from 'node:path'
import { type LocalAgentCommandRule, MAX_PROJECT_COMMAND_RULES, normalizeCommandRules, PROJECT_COMMAND_RULES_DIR, PROJECT_COMMAND_RULES_FILE_NAME, PROJECT_COMMAND_RULES_VERSION, type ProjectCommandRulesFile } from '../../../shared/localAgent/commandRules'

/**
 * 项目级命令信任规则存储：读写 `<project>/.yworkbench/local-agent/command-rules.json`。
 *
 * 约定（与 run-tasks.json 同风格）：
 * - 文件是唯一真相，只有用户显式确认「以后不再询问」或删除规则时才写；
 * - 原子写（tmp + rename），解析失败/字段非法按「没有规则」处理，绝不因此拦住 run；
 * - 内存里带一份缓存，run 启动与审批候选判定都读缓存，避免每轮都打盘。
 */

const cache = new Map<string, LocalAgentCommandRule[]>()

function rulesFilePath(projectPath: string): string {
  return path.join(projectPath, PROJECT_COMMAND_RULES_DIR, PROJECT_COMMAND_RULES_FILE_NAME)
}

/** 规则文件的项目内相对路径（界面展示用）。 */
export function projectCommandRulesRelativePath(): string {
  return `${PROJECT_COMMAND_RULES_DIR}/${PROJECT_COMMAND_RULES_FILE_NAME}`
}

function normalizeFile(value: unknown): LocalAgentCommandRule[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  const record = value as Record<string, unknown>
  return normalizeCommandRules(record.rules)
}

function readFromDisk(projectPath: string): LocalAgentCommandRule[] {
  try {
    return normalizeFile(JSON.parse(fs.readFileSync(rulesFilePath(projectPath), 'utf8')))
  } catch {
    // 文件缺失或内容非法都按空规则处理：规则是体验优化，不该阻塞任何运行。
    return []
  }
}

function writeToDisk(projectPath: string, rules: LocalAgentCommandRule[]): void {
  const filePath = rulesFilePath(projectPath)
  const payload: ProjectCommandRulesFile = { version: PROJECT_COMMAND_RULES_VERSION, updatedAt: Date.now(), rules }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp`
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, filePath)
}

/** 读项目规则（带缓存）：缺失或非法返回空数组。 */
export function readProjectCommandRules(projectPath: string): LocalAgentCommandRule[] {
  const cached = cache.get(projectPath)
  if (cached) return cached
  const rules = readFromDisk(projectPath)
  cache.set(projectPath, rules)
  return rules
}

/** 追加规则：按 pattern 去重（重复确认不叠加），超上限时丢最早加入的条目，保证新确认的规则一定生效。 */
export function addProjectCommandRules(projectPath: string, incoming: unknown): LocalAgentCommandRule[] {
  const current = readProjectCommandRules(projectPath)
  const merged = normalizeCommandRules([...current, ...normalizeCommandRules(incoming)], MAX_PROJECT_COMMAND_RULES * 4)
  const next = merged.length > MAX_PROJECT_COMMAND_RULES ? merged.slice(merged.length - MAX_PROJECT_COMMAND_RULES) : merged
  try {
    writeToDisk(projectPath, next)
  } catch {
    // 写失败（只读盘、WSL 掉线等）：本次仍返回新集合让当前 run 生效，下次运行会回到磁盘旧规则。
  }
  cache.set(projectPath, next)
  return next
}

/** 删除一条规则（按正则全文比对，忽略大小写差异由界面保证）。 */
export function removeProjectCommandRule(projectPath: string, pattern: string): LocalAgentCommandRule[] {
  const target = pattern.trim()
  const current = readProjectCommandRules(projectPath)
  const next = current.filter((rule) => rule.pattern !== target)
  if (next.length === current.length) return current
  try {
    writeToDisk(projectPath, next)
  } catch {
    cache.set(projectPath, next)
    return next
  }
  cache.set(projectPath, next)
  return next
}

/** 丢弃缓存（项目路径被外部改动规则文件后，下一次读取重新打盘）。 */
export function invalidateProjectCommandRules(projectPath: string): void {
  cache.delete(projectPath)
}
