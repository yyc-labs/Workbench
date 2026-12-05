import { createHash } from 'node:crypto'
import path from 'node:path'

export type AgentToolErrorCode =
  | 'INVALID_ARGS'
  | 'PATH_INVALID'
  | 'PATH_DENIED'
  | 'FILE_NOT_FOUND'
  | 'FILE_EXISTS'
  | 'UNSUPPORTED_FILE'
  | 'UNSUPPORTED_ENCODING'
  | 'PRECONDITION_FAILED'
  | 'FILE_CHANGED'
  | 'NO_MATCH'
  | 'MULTIPLE_MATCHES'
  | 'DIRECTORY_NOT_EMPTY'
  | 'TOO_LARGE'
  | 'FILE_ERROR'
  | 'INVALID_REGEX'
  | 'REJECTED'
  | 'COMMAND_FAILED'
  | 'COMMAND_BLOCKED'
  | 'UNKNOWN_TOOL'
  | 'APP_TOOL_FAILED'

export class AgentToolError extends Error {
  readonly code: AgentToolErrorCode
  readonly data?: Record<string, unknown>

  constructor(code: AgentToolErrorCode, message: string, data?: Record<string, unknown>) {
    super(message)
    this.name = 'AgentToolError'
    this.code = code
    this.data = data
  }
}

/** Agent 侧路径一律为项目内相对 POSIX 路径；拒绝盘符、UNC、绝对路径与 `..`。 */
export function normalizeAgentRelativePath(input: unknown): string {
  if (input === undefined || input === null) throw new AgentToolError('INVALID_ARGS', 'path is required', { missing: ['path'] })
  if (typeof input !== 'string') throw new AgentToolError('INVALID_ARGS', 'path must be a string')
  const value = input.trim().replace(/\\/g, '/')
  if (!value) throw new AgentToolError('INVALID_ARGS', 'path is required', { missing: ['path'] })
  if (/^[A-Za-z]:\//.test(value) || value.startsWith('//') || value.startsWith('/')) {
    throw new AgentToolError('PATH_INVALID', 'absolute paths are not allowed; use a project-relative path')
  }
  const segments = value.replace(/^\.\/+/, '').split('/')
  if (segments.some((segment) => segment === '..')) {
    throw new AgentToolError('PATH_INVALID', 'parent directory traversal is not allowed')
  }
  const normalized = segments.filter((segment) => segment && segment !== '.').join('/')
  if (!normalized) throw new AgentToolError('INVALID_ARGS', 'path is required')
  return normalized
}

/**
 * `.`、`./`、`./.`、`.//` 这类「指向自己」的相对写法。
 * 它们归一后是空串，但语义上并不等于「没给 path」：能不能把它当项目根用，由各工具自己决定。
 * 空串与盘符 / UNC 绝对路径一律返回 false（前者是「没给 path」，后者走绝对路径分支）。
 */
export function isAgentSelfPath(input: string): boolean {
  const value = input.trim()
  if (!value || path.isAbsolute(value)) return false
  return value
    .replace(/\\/g, '/')
    .split('/')
    .every((segment) => !segment || segment === '.')
}

export function resolveProjectCwd(projectPath: string, relativePath: unknown): { absolute: string; relative: string } {
  if (relativePath === undefined || relativePath === null || relativePath === '') {
    return { absolute: projectPath, relative: '' }
  }
  if (typeof relativePath !== 'string') throw new AgentToolError('INVALID_ARGS', 'cwd must be a string')
  const trimmed = relativePath.trim()
  // `.`、`./`、`./.` 都是同一个语义：cwd 就是项目根。
  if (!trimmed || isAgentSelfPath(trimmed)) return { absolute: projectPath, relative: '' }
  const relative = normalizeAgentRelativePath(trimmed)
  return { absolute: path.join(projectPath, relative), relative }
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** 磁盘字节哈希：BOM、换行风格都算在内，能和 git、编辑器、Get-FileHash 对齐。 */
export function sha256Bytes(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

/** 换行风格：写盘层只认这两种，落盘前把模型给的内容归一到文件自身风格。 */
export type AgentTextEol = '\n' | '\r\n'

/** 按占优探测换行风格：CRLF 不占少数就用 CRLF，避免同一文件里混进两种行尾。 */
export function detectTextEol(value: string): AgentTextEol {
  let crlf = 0
  let lf = 0
  for (let index = value.indexOf('\n'); index !== -1; index = value.indexOf('\n', index + 1)) {
    if (index > 0 && value[index - 1] === '\r') crlf += 1
    else lf += 1
  }
  return crlf > 0 && crlf >= lf ? '\r\n' : '\n'
}

/** 统一成 LF：CRLF 与孤立的 CR 都按换行处理。 */
export function toLfText(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/** 把内容整体转成指定换行风格（先归一到 LF，再按目标展开）。 */
export function normalizeTextEol(value: string, eol: AgentTextEol): string {
  const lf = toLfText(value)
  return eol === '\n' ? lf : lf.replace(/\n/g, '\r\n')
}

/**
 * 转成 LF 视图，并记住每个字符在原文里的下标。
 * replace_in_file 用它做「容忍 CRLF/LF 差异」的锚点匹配：先在 LF 视图里定位唯一命中，再按下标映射回原文切片，
 * 这样模型照 read_file 显示的 LF 形状写 oldText，也能命中 CRLF 文件。
 */
export function toLfTextWithIndexMap(value: string): { text: string; indexOf: number[] } {
  const chars: string[] = []
  const indexOf: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]
    if (char === '\r') {
      // CRLF 的 CR 不单独占位（换行由紧随的 LF 表示）；孤立 CR 才当作一个换行字符。
      if (value[index + 1] === '\n') continue
      chars.push('\n')
      indexOf.push(index)
      continue
    }
    chars.push(char)
    indexOf.push(index)
  }
  return { text: chars.join(''), indexOf }
}

/** 行数口径：结尾换行不再额外算一行，空文件是 0 行。read_file 与 patch_file 共用，差一行模型就会定位错。 */
export function countTextLines(value: string): number {
  if (!value) return 0
  const lines = value.split('\n')
  return value.endsWith('\n') ? lines.length - 1 : lines.length
}

export interface TextDiffResult {
  added: number
  removed: number
  detail: string
}

/**
 * 轻量前后缀裁剪 diff：用于卡片摘要与展开详情，不做严格 LCS。
 *
 * `added` / `removed` 是「裁掉首尾相同行之后，中间那段新旧行各有多少行」——即改动**跨度**，
 * 不是「改了多少行」，也不是 op 数量。两处相隔较远的单行编辑会得到很大的 added/removed
 * （10 行文件只改第 2、9 行 → +8/-8，而实际只动了 2 行）。
 * 它和 `write_file` / `replace_in_file` / 改动列表共用同一口径，调用方不要用它推断改动规模。
 */
export function buildTextDiff(before: string | null, after: string, maxLines = 160): TextDiffResult {
  const beforeLines = before === null ? [] : before.split('\n')
  const afterLines = after.split('\n')
  let prefix = 0
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) prefix += 1
  let suffix = 0
  while (suffix < beforeLines.length - prefix && suffix < afterLines.length - prefix && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]) suffix += 1
  const removedLines = beforeLines.slice(prefix, beforeLines.length - suffix)
  const addedLines = afterLines.slice(prefix, afterLines.length - suffix)
  const lines: string[] = []
  const contextStart = Math.max(0, prefix - 2)
  for (let index = contextStart; index < prefix; index += 1) lines.push(` ${beforeLines[index]}`)
  for (const line of removedLines) lines.push(`-${line}`)
  for (const line of addedLines) lines.push(`+${line}`)
  const contextEnd = Math.min(afterLines.length, afterLines.length - suffix + 2)
  for (let index = afterLines.length - suffix; index < contextEnd; index += 1) lines.push(` ${afterLines[index]}`)
  const truncated = lines.length > maxLines
  return {
    added: addedLines.length,
    removed: removedLines.length,
    detail: truncated ? `${lines.slice(0, maxLines).join('\n')}\n… (${lines.length - maxLines} more lines)` : lines.join('\n'),
  }
}
