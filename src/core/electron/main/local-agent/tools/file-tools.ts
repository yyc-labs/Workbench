import path from 'node:path'
import type { LocalAgentLocale } from '../../../../shared/localAgent/types'
import { translateMain } from '../../mainI18n'
import { isLikelyBinaryByExtension } from '../../project-file/shared'
import { type AgentExclusions, type AgentTextState, createTextFile, isWritablePath, listDirectoryEntries, readAbsoluteTextState, readTextState, searchProjectText, writeTextFileChecked } from '../file-ops'
import { AgentToolError, buildTextDiff, normalizeAgentRelativePath, sha256Text } from '../path-utils'

const MAX_READ_CONTENT_CHARS = 40_000
const MAX_READ_LINES = 600
const MAX_DETAIL_CHARS = 30_000

export interface BuiltinToolResult {
  ok: boolean
  code?: string
  summary: string
  detail?: string
  data?: Record<string, unknown>
  /** read_image 专用：已落盘的图片引用，由主循环补一条合成 user 消息带进上下文。 */
  image?: {
    path: string
    label: string
    mimeType: string
    width: number
    height: number
    sha256: string
  }
  change?: {
    path: string
    kind: 'create' | 'overwrite'
    beforeSha: string | null
    afterSha: string
    added: number
    removed: number
    backupContent: string | null
  }
}

function assertWritable(relativePath: string, exclusions: AgentExclusions): void {
  const check = isWritablePath(relativePath, exclusions)
  if (!check.writable) throw new AgentToolError('PATH_DENIED', check.reason ?? 'this path cannot be written')
}

function truncateDetail(value: string): string {
  return value.length > MAX_DETAIL_CHARS ? `${value.slice(0, MAX_DETAIL_CHARS)}\n… (${value.length - MAX_DETAIL_CHARS} more chars)` : value
}

async function listFiles(projectPath: string, args: Record<string, unknown>, exclusions: AgentExclusions): Promise<BuiltinToolResult> {
  const requestedPath = typeof args.path === 'string' ? args.path.trim() : ''
  const relativeDir = requestedPath && requestedPath !== '.' ? normalizeAgentRelativePath(requestedPath) : ''
  const requestedDepth = Number(args.depth)
  const depth = Number.isFinite(requestedDepth) ? requestedDepth : 2
  const { entries, truncated } = await listDirectoryEntries(projectPath, relativeDir, depth, exclusions)
  return {
    ok: true,
    summary: `Listed ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}${relativeDir ? ` under ${relativeDir}` : ''}${truncated ? ' (truncated)' : ''}`,
    detail: entries.join('\n'),
    data: { entries, truncated },
  }
}

/** 项目外文件只允许读取用户本次消息里明确附带的那些；比较按平台归一。 */
function isReadableAbsolutePath(target: string, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return false
  const normalize = (value: string) => {
    const resolved = path.resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const key = normalize(target)
  return allowlist.some((item) => normalize(item) === key)
}

async function readFile(projectPath: string, args: Record<string, unknown>, readableAbsolutePaths: readonly string[]): Promise<BuiltinToolResult> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  let label: string
  let state: AgentTextState | null
  if (path.isAbsolute(rawPath)) {
    if (!isReadableAbsolutePath(rawPath, readableAbsolutePaths)) {
      throw new AgentToolError('PATH_DENIED', 'absolute paths are only readable for files the user attached to this message; use a project-relative path')
    }
    if (isLikelyBinaryByExtension(rawPath)) throw new AgentToolError('UNSUPPORTED_FILE', `${rawPath} is not a text file`)
    label = rawPath
    state = await readAbsoluteTextState(rawPath)
  } else {
    label = normalizeAgentRelativePath(rawPath)
    state = await readTextState(projectPath, label)
  }
  if (!state) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist`)
  const requestedStart = Number(args.startLine)
  const requestedEnd = Number(args.endLine)
  const hasRange = Number.isFinite(requestedStart) || Number.isFinite(requestedEnd)
  const allLines = state.content.split('\n')
  const totalLines = allLines.length
  let startLine = Number.isFinite(requestedStart) ? Math.max(1, Math.trunc(requestedStart)) : 1
  let endLine = Number.isFinite(requestedEnd) ? Math.min(totalLines, Math.trunc(requestedEnd)) : startLine + MAX_READ_LINES - 1
  if (!hasRange) {
    startLine = 1
    endLine = Math.min(totalLines, MAX_READ_LINES)
  }
  if (endLine < startLine) endLine = startLine
  let content = allLines.slice(startLine - 1, endLine).join('\n')
  let truncated = endLine < totalLines || content.length > MAX_READ_CONTENT_CHARS
  if (content.length > MAX_READ_CONTENT_CHARS) {
    content = content.slice(0, MAX_READ_CONTENT_CHARS)
    truncated = true
  }
  return {
    ok: true,
    summary: `Read ${label} (lines ${startLine}-${endLine} of ${totalLines}${truncated ? ', truncated' : ''})`,
    detail: truncateDetail(content),
    data: {
      path: label,
      sha256: state.sha256,
      size: state.size,
      mtimeMs: state.mtimeMs,
      totalLines,
      startLine,
      endLine,
      truncated,
      content,
    },
  }
}

export function formatSearchSummary(locale: LocalAgentLocale, result: { totalMatches: number; fileCount: number; shown: number; limited: boolean }): string {
  if (result.limited) {
    return translateMain(locale, 'localAgent.search.limited', { shown: result.shown, total: result.totalMatches })
  }
  return translateMain(locale, 'localAgent.search.summary', { total: result.totalMatches, files: result.fileCount })
}

async function searchText(projectPath: string, args: Record<string, unknown>, exclusions: AgentExclusions, locale: LocalAgentLocale): Promise<BuiltinToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) throw new AgentToolError('INVALID_ARGS', 'query is required')
  const includeGlobs = Array.isArray(args.includeGlobs) ? args.includeGlobs.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : undefined
  const caseSensitive = args.caseSensitive === true
  const regex = args.regex === true
  const filesOnly = args.filesOnly === true
  const result = await searchProjectText(projectPath, query, { includeGlobs, caseSensitive, regex, filesOnly, exclusions })
  return {
    ok: true,
    summary: filesOnly ? `${result.fileCount} file(s) match${result.limited ? ' (truncated)' : ''}` : formatSearchSummary(locale, { totalMatches: result.totalMatches, fileCount: result.fileCount, shown: result.matches.length, limited: result.limited }),
    detail: truncateDetail(result.matches.join('\n')),
    data: {
      matches: result.matches,
      totalMatches: result.totalMatches,
      fileCount: result.fileCount,
      limited: result.limited,
    },
  }
}

async function writeFile(projectPath: string, args: Record<string, unknown>, maxFileWriteBytes: number, exclusions: AgentExclusions): Promise<BuiltinToolResult> {
  const relativePath = normalizeAgentRelativePath(args.path)
  assertWritable(relativePath, exclusions)
  if (typeof args.content !== 'string') throw new AgentToolError('INVALID_ARGS', 'content must be a string')
  const content = args.content
  if (Buffer.byteLength(content, 'utf8') > maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  const mode = args.mode === 'create' ? 'create' : args.mode === 'overwrite' ? 'overwrite' : null
  if (!mode) throw new AgentToolError('INVALID_ARGS', "mode must be 'create' or 'overwrite'")
  const current = await readTextState(projectPath, relativePath)

  if (mode === 'create') {
    if (current) throw new AgentToolError('FILE_EXISTS', `${relativePath} already exists; read it and use mode=overwrite`)
    const written = await createTextFile(projectPath, relativePath, content)
    const diff = buildTextDiff(null, content)
    return {
      ok: true,
      summary: `Created ${relativePath} (+${diff.added})`,
      detail: truncateDetail(diff.detail),
      data: { ok: true, path: relativePath, sha256: sha256Text(content), size: written.size },
      change: { path: relativePath, kind: 'create', beforeSha: null, afterSha: sha256Text(content), added: diff.added, removed: 0, backupContent: null },
    }
  }

  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${relativePath} does not exist; use mode=create for new files`)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${relativePath} requires expectedSha256; read the file first`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${relativePath} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  if (current.content === content) {
    return { ok: true, summary: `${relativePath} is unchanged`, data: { ok: true, path: relativePath, sha256: current.sha256, unchanged: true } }
  }
  // 写执行时再校验一次 sha（读→算 diff→写之间的窗口），并原子替换。
  await writeTextFileChecked(projectPath, relativePath, content, expectedSha256)
  const diff = buildTextDiff(current.content, content)
  return {
    ok: true,
    summary: `Wrote ${relativePath} (+${diff.added}/-${diff.removed})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: relativePath, sha256: sha256Text(content), added: diff.added, removed: diff.removed },
    change: { path: relativePath, kind: 'overwrite', beforeSha: current.sha256, afterSha: sha256Text(content), added: diff.added, removed: diff.removed, backupContent: current.content },
  }
}

type ReplaceEdit = { oldText: string; newText: string }

function normalizeEdits(args: Record<string, unknown>): ReplaceEdit[] {
  if (Array.isArray(args.edits)) {
    const edits: ReplaceEdit[] = []
    for (const raw of args.edits as unknown[]) {
      if (!raw || typeof raw !== 'object') throw new AgentToolError('INVALID_ARGS', 'each edit must be an object with oldText and newText')
      const item = raw as Record<string, unknown>
      if (typeof item.oldText !== 'string' || !item.oldText) throw new AgentToolError('INVALID_ARGS', 'edit.oldText must be a non-empty string')
      if (typeof item.newText !== 'string') throw new AgentToolError('INVALID_ARGS', 'edit.newText must be a string')
      edits.push({ oldText: item.oldText, newText: item.newText })
    }
    if (edits.length === 0) throw new AgentToolError('INVALID_ARGS', 'edits must contain at least one replacement')
    if (edits.length > 50) throw new AgentToolError('INVALID_ARGS', 'edits supports at most 50 replacements per call')
    return edits
  }
  if (typeof args.oldText !== 'string' || !args.oldText) throw new AgentToolError('INVALID_ARGS', 'oldText is required (or pass an edits array)')
  if (typeof args.newText !== 'string') throw new AgentToolError('INVALID_ARGS', 'newText must be a string')
  return [{ oldText: args.oldText, newText: args.newText }]
}

async function replaceInFile(projectPath: string, args: Record<string, unknown>, maxFileWriteBytes: number, exclusions: AgentExclusions): Promise<BuiltinToolResult> {
  const relativePath = normalizeAgentRelativePath(args.path)
  assertWritable(relativePath, exclusions)
  const edits = normalizeEdits(args)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${relativePath} requires expectedSha256; read the file first`)
  const current = await readTextState(projectPath, relativePath)
  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${relativePath} does not exist`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${relativePath} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  // 批量替换按序应用：每一处都必须恰好命中一次；任何一处失败整体不落盘（原子写）。
  let work = current.content
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index]
    const occurrenceCount = work.split(edit.oldText).length - 1
    if (occurrenceCount === 0) throw new AgentToolError('NO_MATCH', `edits[${index}].oldText was not found in ${relativePath}; read the file again and copy the exact text`, { editIndex: index })
    if (occurrenceCount > 1) throw new AgentToolError('MULTIPLE_MATCHES', `edits[${index}].oldText matched ${occurrenceCount} times in ${relativePath}; include more surrounding context`, { editIndex: index, occurrenceCount })
    work = work.replace(edit.oldText, edit.newText)
  }
  if (work === current.content) {
    return { ok: true, summary: `${relativePath} is unchanged`, data: { ok: true, path: relativePath, sha256: current.sha256, unchanged: true } }
  }
  if (Buffer.byteLength(work, 'utf8') > maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  await writeTextFileChecked(projectPath, relativePath, work, expectedSha256)
  const diff = buildTextDiff(current.content, work)
  return {
    ok: true,
    summary: `Edited ${relativePath} (${edits.length} replacement${edits.length === 1 ? '' : 's'}, +${diff.added}/-${diff.removed})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: relativePath, sha256: sha256Text(work), added: diff.added, removed: diff.removed, applied: edits.length },
    change: { path: relativePath, kind: 'overwrite', beforeSha: current.sha256, afterSha: sha256Text(work), added: diff.added, removed: diff.removed, backupContent: current.content },
  }
}

export async function executeFileTool(name: string, args: Record<string, unknown>, projectPath: string, maxFileWriteBytes: number, exclusions: AgentExclusions, locale: LocalAgentLocale = 'en-US', readableAbsolutePaths: readonly string[] = []): Promise<BuiltinToolResult> {
  switch (name) {
    case 'list_files':
      return await listFiles(projectPath, args, exclusions)
    case 'read_file':
      return await readFile(projectPath, args, readableAbsolutePaths)
    case 'search_text':
      return await searchText(projectPath, args, exclusions, locale)
    case 'write_file':
      return await writeFile(projectPath, args, maxFileWriteBytes, exclusions)
    case 'replace_in_file':
      return await replaceInFile(projectPath, args, maxFileWriteBytes, exclusions)
    default:
      throw new AgentToolError('UNKNOWN_TOOL', `unknown tool: ${name}`)
  }
}
