import path from 'node:path'
import type { LocalAgentChangeScope, LocalAgentLocale, LocalAgentRunChange } from '../../../../shared/localAgent/types'
import { translateMain } from '../../mainI18n'
import { isLikelyBinaryByExtension } from '../../project-file/shared'
import { resolveFileAccess } from '../file-access'
import { type AgentExclusions, type AgentTextState, createAbsoluteTextFile, createTextFile, isWritablePath, listAbsoluteDirectoryEntries, listDirectoryEntries, readAbsoluteTextState, readTextState, searchAbsoluteText, searchProjectText, writeAbsoluteTextFileChecked, writeTextFileChecked } from '../file-ops'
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
  /** 写盘改动：seq 由写前备份分配，主循环补齐 at 后落 changes。 */
  change?: Omit<LocalAgentRunChange, 'at'>
}

export interface FileToolContext {
  projectPath: string
  maxFileWriteBytes: number
  exclusions: AgentExclusions
  locale?: LocalAgentLocale
  /** 用户本轮消息附带的项目外文件：读写均放行。 */
  attachmentPaths?: readonly string[]
  /** 本应用 local-agent 存储根目录：只读。 */
  localAgentStorageDir?: string
  /** 项目/主目录之外的写入审批；缺省视为不可审批。 */
  requestFileWrite?: (input: { path: string }) => Promise<boolean>
  /** 写前备份：先落备份再写盘，返回改动 seq；缺省（单测）返回 0。 */
  prepareWrite?: (input: { path: string; scope: LocalAgentChangeScope; backupContent: string | null }) => Promise<number>
}

interface ResolvedToolPath {
  scope: LocalAgentChangeScope
  /** project=相对路径；absolute=绝对路径。 */
  path: string
  /** absolute 时的真实目标。 */
  target?: string
}

function accessInput(context: FileToolContext) {
  return { projectPath: context.projectPath, localAgentStorageDir: context.localAgentStorageDir, attachmentPaths: context.attachmentPaths }
}

function truncateDetail(value: string): string {
  return value.length > MAX_DETAIL_CHARS ? `${value.slice(0, MAX_DETAIL_CHARS)}\n… (${value.length - MAX_DETAIL_CHARS} more chars)` : value
}

async function resolveReadPath(rawPath: string, context: FileToolContext): Promise<ResolvedToolPath> {
  if (path.isAbsolute(rawPath)) {
    const access = await resolveFileAccess(rawPath, 'read', accessInput(context))
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') throw new AgentToolError('PATH_DENIED', 'reading outside the project and home directory is not allowed')
    if (isLikelyBinaryByExtension(access.displayPath)) throw new AgentToolError('UNSUPPORTED_FILE', `${access.displayPath} is not a text file`)
    if (access.scope === 'project') return { scope: 'project', path: path.relative(context.projectPath, access.target).split(path.sep).join('/') }
    return { scope: 'absolute', path: access.displayPath, target: access.target }
  }
  return { scope: 'project', path: normalizeAgentRelativePath(rawPath) }
}

async function resolveWritePath(rawPath: string, context: FileToolContext): Promise<ResolvedToolPath> {
  if (path.isAbsolute(rawPath)) {
    const access = await resolveFileAccess(rawPath, 'write', accessInput(context))
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') {
      if (!context.requestFileWrite) {
        throw new AgentToolError('PATH_DENIED', 'writing outside the project and home directory needs user approval, which is unavailable in this run')
      }
      if (!(await context.requestFileWrite({ path: access.displayPath }))) {
        throw new AgentToolError('REJECTED', 'the user rejected this write')
      }
    }
    if (access.kind !== 'allow') throw new AgentToolError('PATH_DENIED', 'this path cannot be written')
    if (isLikelyBinaryByExtension(access.displayPath)) {
      throw new AgentToolError('UNSUPPORTED_FILE', `${access.displayPath} looks like a binary file; write a small script and run it with run_command instead`)
    }
    if (access.scope === 'project') {
      // 项目内绝对路径仍要走排除目录/.git 规则，不能借绝对路径绕过。
      const relative = path.relative(context.projectPath, access.target).split(path.sep).join('/')
      const check = isWritablePath(relative, context.exclusions)
      if (!check.writable) throw new AgentToolError('PATH_DENIED', check.reason ?? 'this path cannot be written')
      return { scope: 'project', path: relative }
    }
    return { scope: 'absolute', path: access.displayPath, target: access.target }
  }
  const relative = normalizeAgentRelativePath(rawPath)
  const check = isWritablePath(relative, context.exclusions)
  if (!check.writable) throw new AgentToolError('PATH_DENIED', check.reason ?? 'this path cannot be written')
  return { scope: 'project', path: relative }
}

async function readTargetState(target: ResolvedToolPath, context: FileToolContext): Promise<AgentTextState | null> {
  return target.scope === 'absolute' ? await readAbsoluteTextState(target.target as string) : await readTextState(context.projectPath, target.path)
}

async function prepareChange(input: { path: string; scope: LocalAgentChangeScope; backupContent: string | null }, context: FileToolContext): Promise<number> {
  return context.prepareWrite ? await context.prepareWrite(input) : 0
}

async function listFiles(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const requestedPath = typeof args.path === 'string' ? args.path.trim() : ''
  const requestedDepth = Number(args.depth)
  const depth = Number.isFinite(requestedDepth) ? requestedDepth : 2
  if (requestedPath && path.isAbsolute(requestedPath)) {
    const access = await resolveFileAccess(requestedPath, 'read', accessInput(context))
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') throw new AgentToolError('PATH_DENIED', 'listing outside the project and home directory is not allowed')
    const { entries, truncated } = await listAbsoluteDirectoryEntries(access.target, depth, context.exclusions)
    return {
      ok: true,
      summary: `Listed ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'} under ${access.displayPath}${truncated ? ' (truncated)' : ''}`,
      detail: entries.join('\n'),
      data: { entries, truncated },
    }
  }
  const relativeDir = requestedPath && requestedPath !== '.' ? normalizeAgentRelativePath(requestedPath) : ''
  const { entries, truncated } = await listDirectoryEntries(context.projectPath, relativeDir, depth, context.exclusions)
  return {
    ok: true,
    summary: `Listed ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}${relativeDir ? ` under ${relativeDir}` : ''}${truncated ? ' (truncated)' : ''}`,
    detail: entries.join('\n'),
    data: { entries, truncated },
  }
}

async function readFile(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  const target = await resolveReadPath(rawPath, context)
  const label = target.path
  const state = await readTargetState(target, context)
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

async function searchText(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) throw new AgentToolError('INVALID_ARGS', 'query is required')
  const includeGlobs = Array.isArray(args.includeGlobs) ? args.includeGlobs.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())) : undefined
  const caseSensitive = args.caseSensitive === true
  const regex = args.regex === true
  const filesOnly = args.filesOnly === true
  const rawPath = typeof args.path === 'string' ? args.path.trim() : ''
  const locale = context.locale ?? 'en-US'
  let result: Awaited<ReturnType<typeof searchProjectText>>
  if (rawPath) {
    const absolute = path.isAbsolute(rawPath) ? rawPath : path.resolve(context.projectPath, normalizeAgentRelativePath(rawPath))
    const access = await resolveFileAccess(absolute, 'read', accessInput(context))
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') throw new AgentToolError('PATH_DENIED', 'searching outside the project and home directory is not allowed')
    result = await searchAbsoluteText(access.target, query, { includeGlobs, caseSensitive, regex, filesOnly, exclusions: context.exclusions })
  } else {
    result = await searchProjectText(context.projectPath, query, { includeGlobs, caseSensitive, regex, filesOnly, exclusions: context.exclusions })
  }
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

function requirePathArg(args: Record<string, unknown>): string {
  return typeof args.path === 'string' ? args.path.trim() : ''
}

async function writeFile(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const rawPath = requirePathArg(args)
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  const target = await resolveWritePath(rawPath, context)
  if (typeof args.content !== 'string') throw new AgentToolError('INVALID_ARGS', args.content === undefined ? 'content is required' : 'content must be a string', args.content === undefined ? { missing: ['content'] } : undefined)
  const content = args.content
  if (Buffer.byteLength(content, 'utf8') > context.maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  const mode = args.mode === 'create' ? 'create' : args.mode === 'overwrite' ? 'overwrite' : null
  if (!mode) throw new AgentToolError('INVALID_ARGS', args.mode === undefined ? 'mode is required' : "mode must be 'create' or 'overwrite'", args.mode === undefined ? { missing: ['mode'] } : undefined)
  const current = await readTargetState(target, context)
  const label = target.path

  if (mode === 'create') {
    if (current) throw new AgentToolError('FILE_EXISTS', `${label} already exists; read it and use mode=overwrite`)
    const seq = await prepareChange({ path: label, scope: target.scope, backupContent: null }, context)
    const written = target.scope === 'absolute' ? await createAbsoluteTextFile(target.target as string, content) : await createTextFile(context.projectPath, label, content)
    const diff = buildTextDiff(null, content)
    return {
      ok: true,
      summary: `Created ${label} (+${diff.added})`,
      detail: truncateDetail(diff.detail),
      data: { ok: true, path: label, sha256: sha256Text(content), size: written.size },
      change: { seq, scope: target.scope, path: label, kind: 'create', beforeSha: null, afterSha: sha256Text(content), added: diff.added, removed: 0 },
    }
  }

  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist; use mode=create for new files`)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${label} requires expectedSha256; read the file first`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${label} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  if (current.content === content) {
    return { ok: true, summary: `${label} is unchanged`, data: { ok: true, path: label, sha256: current.sha256, unchanged: true } }
  }
  // 写执行时再校验一次 sha（读→算 diff→写之间的窗口），并原子替换。
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: current.content }, context)
  if (target.scope === 'absolute') await writeAbsoluteTextFileChecked(target.target as string, content, expectedSha256)
  else await writeTextFileChecked(context.projectPath, label, content, expectedSha256)
  const diff = buildTextDiff(current.content, content)
  return {
    ok: true,
    summary: `Wrote ${label} (+${diff.added}/-${diff.removed})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: label, sha256: sha256Text(content), added: diff.added, removed: diff.removed },
    change: { seq, scope: target.scope, path: label, kind: 'overwrite', beforeSha: current.sha256, afterSha: sha256Text(content), added: diff.added, removed: diff.removed },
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

async function replaceInFile(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const rawPath = requirePathArg(args)
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  const target = await resolveWritePath(rawPath, context)
  const label = target.path
  const edits = normalizeEdits(args)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${label} requires expectedSha256; read the file first`)
  const current = await readTargetState(target, context)
  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${label} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  // 批量替换按序应用：每一处都必须恰好命中一次；任何一处失败整体不落盘（原子写）。
  let work = current.content
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index]
    const occurrenceCount = work.split(edit.oldText).length - 1
    if (occurrenceCount === 0) throw new AgentToolError('NO_MATCH', `edits[${index}].oldText was not found in ${label}; read the file again and copy the exact text`, { editIndex: index })
    if (occurrenceCount > 1) throw new AgentToolError('MULTIPLE_MATCHES', `edits[${index}].oldText matched ${occurrenceCount} times in ${label}; include more surrounding context`, { editIndex: index, occurrenceCount })
    work = work.replace(edit.oldText, edit.newText)
  }
  if (work === current.content) {
    return { ok: true, summary: `${label} is unchanged`, data: { ok: true, path: label, sha256: current.sha256, unchanged: true } }
  }
  if (Buffer.byteLength(work, 'utf8') > context.maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: current.content }, context)
  if (target.scope === 'absolute') await writeAbsoluteTextFileChecked(target.target as string, work, expectedSha256)
  else await writeTextFileChecked(context.projectPath, label, work, expectedSha256)
  const diff = buildTextDiff(current.content, work)
  return {
    ok: true,
    summary: `Edited ${label} (${edits.length} replacement${edits.length === 1 ? '' : 's'}, +${diff.added}/-${diff.removed})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: label, sha256: sha256Text(work), added: diff.added, removed: diff.removed, applied: edits.length },
    change: { seq, scope: target.scope, path: label, kind: 'overwrite', beforeSha: current.sha256, afterSha: sha256Text(work), added: diff.added, removed: diff.removed },
  }
}

export async function executeFileTool(name: string, args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  switch (name) {
    case 'list_files':
      return await listFiles(args, context)
    case 'read_file':
      return await readFile(args, context)
    case 'search_text':
      return await searchText(args, context)
    case 'write_file':
      return await writeFile(args, context)
    case 'replace_in_file':
      return await replaceInFile(args, context)
    default:
      throw new AgentToolError('UNKNOWN_TOOL', `unknown tool: ${name}`)
  }
}
