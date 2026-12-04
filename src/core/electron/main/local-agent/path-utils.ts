import { createHash } from 'node:crypto'
import path from 'node:path'

export type AgentToolErrorCode =
  | 'INVALID_ARGS'
  | 'PATH_INVALID'
  | 'PATH_DENIED'
  | 'FILE_NOT_FOUND'
  | 'FILE_EXISTS'
  | 'UNSUPPORTED_FILE'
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

export function resolveProjectCwd(projectPath: string, relativePath: unknown): { absolute: string; relative: string } {
  if (relativePath === undefined || relativePath === null || relativePath === '') {
    return { absolute: projectPath, relative: '' }
  }
  if (typeof relativePath !== 'string') throw new AgentToolError('INVALID_ARGS', 'cwd must be a string')
  const trimmed = relativePath.trim()
  if (!trimmed || trimmed === '.' || trimmed === './') return { absolute: projectPath, relative: '' }
  const relative = normalizeAgentRelativePath(trimmed)
  return { absolute: path.join(projectPath, relative), relative }
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

export interface TextDiffResult {
  added: number
  removed: number
  detail: string
}

/** 轻量前后缀裁剪 diff：用于卡片摘要与展开详情，不做严格 LCS。 */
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
