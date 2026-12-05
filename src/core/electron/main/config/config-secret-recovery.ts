import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { AppConfig } from '../../../shared/types'
import { collectConfigSecrets } from '../config-secrets'

/**
 * 密钥恢复：从「旧 safeStorage 密钥库」和「config.json 历史快照」里把密钥补回来。
 *
 * 背景：safeStorage 的密文与写出它的可执行体绑定。换过安装路径 / 换过构建跑过之后，
 * 老密文谁解不开，表现就是设置里一片空白、只能一条条重填。历史快照（每日快照、单代 .bak）
 * 里这些密钥还是明文，是唯一还能救回来的来源。
 *
 * 原则（宁可少恢复，也不写错值）：
 * - 只填补「当前为空」的槽位，绝不覆盖已有值；
 * - 同一个键有多份来源时，取最新的那份；
 * - 只认当前配置里仍然存在的槽位，不给已删除的 provider / profile 复活密钥。
 */

export interface SecretRecoveryCandidate {
  /** 快照文件的绝对路径。 */
  path: string
  /** 展示用文件名。 */
  name: string
  /** 快照文件的 mtime（较新的优先）。 */
  updatedAt: number
  /** 该快照里仍为明文的密钥。 */
  secrets: Record<string, string>
}

export interface SecretRecoveryPlan {
  /** 逻辑键 → 可恢复的明文值。 */
  fills: Record<string, string>
  /** 实际被用到的来源文件名（去重、按优先顺序）。 */
  sources: string[]
  /** 每个键取自哪个来源（排查用）。 */
  origins: Record<string, string>
}

/** 与 config.json 同目录的历史快照是否值得读：涵盖 .bak / .daily-* / .corrupt-* / .wiped-* / local-agent.backup-*。 */
function isRecoverySourceName(name: string, configFileName: string): boolean {
  if (name === configFileName) return false
  if (name.startsWith(`${configFileName}.`)) return true
  if (name.endsWith(`.${configFileName}`)) return true
  return false
}

/**
 * 列出所有可能含明文密钥的历史快照，按 mtime 从新到旧。
 *
 * 只做「读 + 收集」，不判断哪些键还缺；调用方用 buildSecretRecoveryPlan 收敛。
 */
export function listSecretRecoveryCandidates(configPath: string): SecretRecoveryCandidate[] {
  const dir = dirname(configPath)
  const configFileName = basename(configPath)
  if (!existsSync(dir)) return []

  const candidates: SecretRecoveryCandidate[] = []
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }

  for (const name of names) {
    if (!isRecoverySourceName(name, configFileName)) continue
    const path = join(dir, name)
    try {
      if (!statSync(path).isFile()) continue
      const parsed = JSON.parse(readFileSync(path, 'utf-8')) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const secrets = collectConfigSecrets(parsed as AppConfig)
      if (Object.keys(secrets).length === 0) continue
      candidates.push({ path, name, updatedAt: statSync(path).mtimeMs, secrets })
    } catch {
      // 单个快照读不动（半截文件 / 非 JSON）就跳过，不影响其它来源。
    }
  }

  return candidates.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * 为「仍然为空的槽位」挑出可恢复的值。
 *
 * @param missingKeys 当前配置里存在但值为空的密钥键（见 collectClearedSecretKeys）
 * @param candidates listSecretRecoveryCandidates 的结果（必须已按新→旧排序）
 */
export function buildSecretRecoveryPlan(missingKeys: readonly string[], candidates: readonly SecretRecoveryCandidate[]): SecretRecoveryPlan {
  const fills: Record<string, string> = {}
  const origins: Record<string, string> = {}
  const sources: string[] = []

  for (const key of missingKeys) {
    if (fills[key]) continue
    for (const candidate of candidates) {
      const value = candidate.secrets[key]
      if (!value) continue
      fills[key] = value
      origins[key] = candidate.name
      if (!sources.includes(candidate.name)) sources.push(candidate.name)
      break
    }
  }

  return { fills, sources, origins }
}
