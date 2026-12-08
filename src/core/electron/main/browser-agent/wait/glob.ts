import { GLOB_MAX_CHARS } from './constants'

/**
 * 受限 glob：`*` 匹配单段（不跨 `/`），`**` 匹配任意段。
 * 主进程不执行任意正则，避免 ReDoS；非法模式在 schema 阶段直接拒绝。
 */
export class GlobError extends Error {}

export function compileGlob(pattern: string): RegExp {
  if (typeof pattern !== 'string' || !pattern.trim()) throw new GlobError('glob pattern must be a non-empty string')
  if (pattern.length > GLOB_MAX_CHARS) throw new GlobError(`glob pattern is longer than ${GLOB_MAX_CHARS} chars`)
  let source = '^'
  let index = 0
  while (index < pattern.length) {
    const char = pattern[index]
    if (char === '*' && pattern[index + 1] === '*') {
      source += '.*'
      index += 2
      continue
    }
    if (char === '*') {
      source += '[^/]*'
      index += 1
      continue
    }
    source += char.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    index += 1
  }
  source += '$'
  try {
    return new RegExp(source, 'i')
  } catch (error) {
    throw new GlobError(error instanceof Error ? error.message : String(error))
  }
}

/** schema 校验用：只验证模式合法，不缓存。 */
export function isValidGlob(pattern: string): boolean {
  try {
    compileGlob(pattern)
    return true
  } catch {
    return false
  }
}

export function globMatches(pattern: string, value: string): boolean {
  try {
    return compileGlob(pattern).test(value)
  } catch {
    return false
  }
}
