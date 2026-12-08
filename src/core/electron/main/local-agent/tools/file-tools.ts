import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { LocalAgentChangeScope, LocalAgentLocale, LocalAgentRunChange } from '../../../../shared/localAgent/types'
import { translateMain } from '../../mainI18n'
import { isLikelyBinaryByExtension } from '../../project-file/shared'
import { isSystemTempPath, resolveFileAccess } from '../file-access'
import {
  type AgentDeleteProbe,
  type AgentExclusions,
  type AgentTextState,
  createAbsoluteTextFile,
  createTextFile,
  deleteAbsoluteEntry,
  deleteProjectEntry,
  isWritablePath,
  listAbsoluteDirectoryEntries,
  listDirectoryEntries,
  probeAbsoluteDeletion,
  probeProjectDeletion,
  readAbsoluteTextState,
  readTextState,
  searchAbsoluteText,
  searchFileText,
  searchProjectText,
  writeAbsoluteTextFileChecked,
  writeTextFileChecked,
} from '../file-ops'
import { AgentToolError, buildTextDiff, countTextLines, detectTextEol, isAgentSelfPath, normalizeAgentRelativePath, normalizeTextEol, sha256Bytes, toLfText, toLfTextWithIndexMap } from '../path-utils'
import { applyFilePatch, parseFilePatchOps } from './patch-ops'
import { hasRegexMetacharacters } from './search-query'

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
  /** 项目/主目录/临时目录之外的写入审批，以及不可备份删除的确认；缺省视为不可审批。 */
  requestFileWrite?: (input: { path: string; operation?: 'write' | 'delete'; permanent?: boolean }) => Promise<boolean>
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

/**
 * 写盘前的两个纯函数辅助：内容按文件自身换行风格落盘（BOM 由 file-ops 保留），
 * 回执里的 sha256 一律取「落盘字节」的哈希，与 read_file、撤销/drift 回读同一坐标系。
 */
function diskSha256(content: string, hadBom: boolean): string {
  return sha256Bytes(Buffer.from(hadBom ? `\uFEFF${content}` : content, 'utf8'))
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + needle.length)) count += 1
  return count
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
  // 项目根本身必然是目录：交给 readFile 给出「用 list_files」的可执行提示，
  // 不要把空串丢给读取层（那里还会再 normalize 一次，又变成 path is required）。
  if (isAgentSelfPath(rawPath)) return { scope: 'project', path: '' }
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
      // 审批通过：直接按绝对路径写入；此前 approvals 分支不能落到下面的 allow 断言。
      if (isLikelyBinaryByExtension(access.displayPath)) {
        throw new AgentToolError('UNSUPPORTED_FILE', `${access.displayPath} looks like a binary file; write a small script and run it with run_command instead`)
      }
      return { scope: 'absolute', path: access.displayPath, target: access.target }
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
  if (isAgentSelfPath(rawPath)) {
    throw new AgentToolError('INVALID_ARGS', 'path must point at a file inside the project; "." is the project root and cannot be written')
  }
  const relative = normalizeAgentRelativePath(rawPath)
  const check = isWritablePath(relative, context.exclusions)
  if (!check.writable) throw new AgentToolError('PATH_DENIED', check.reason ?? 'this path cannot be written')
  return { scope: 'project', path: relative }
}

interface ResolvedDeletePath extends ResolvedToolPath {
  /** 超出免审批范围，需要一次用户确认。 */
  requiresApproval: boolean
}

/**
 * 删除路径判定：与写入同一套可达范围，但最终组件不跟随符号链接（删除的是链接本身）。
 * 需要审批时只标记，不在这里询问——不可备份的删除要合并成同一次确认。
 */
async function resolveDeletePath(rawPath: string, context: FileToolContext): Promise<ResolvedDeletePath> {
  if (path.isAbsolute(rawPath)) {
    const access = await resolveFileAccess(rawPath, 'delete', accessInput(context), { followFinalSymlink: false })
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') {
      return { scope: 'absolute', path: access.displayPath, target: access.target, requiresApproval: true }
    }
    if (access.scope === 'project') {
      // 项目内绝对路径仍需排除目录/.git 规则，不能借绝对路径绕过。
      const relative = path.relative(context.projectPath, access.target).split(path.sep).join('/')
      const check = isWritablePath(relative, context.exclusions)
      if (!check.writable) throw new AgentToolError('PATH_DENIED', check.reason ?? 'this path cannot be deleted')
      return { scope: 'project', path: relative, requiresApproval: false }
    }
    return { scope: 'absolute', path: access.displayPath, target: access.target, requiresApproval: false }
  }
  if (isAgentSelfPath(rawPath)) {
    throw new AgentToolError('INVALID_ARGS', 'path must point at a file inside the project; "." is the project root and cannot be deleted')
  }
  const relative = normalizeAgentRelativePath(rawPath)
  const check = isWritablePath(relative, context.exclusions)
  if (!check.writable) throw new AgentToolError('PATH_DENIED', check.reason ?? 'this path cannot be deleted')
  return { scope: 'project', path: relative, requiresApproval: false }
}

/** 撤销不可用的原因（空字符串表示可撤销）：与 probe 记录的备份情况一一对应。 */
function deleteUndoNote(probe: AgentDeleteProbe): string {
  if (probe.kind === 'directory') return ''
  if (probe.isSymlink) return ' (link; undo unavailable)'
  if (probe.backupSkipped === 'too-large') return ' (too large; undo unavailable)'
  if (probe.backupSkipped === 'encoding') return ' (non-UTF-8; undo unavailable)'
  return probe.content === null ? ' (binary; undo unavailable)' : ''
}

/** 删除前二次探测的一致性判定：内容/链接属性/目录内容任一变化都视为文件已被改动。 */
function sameDeletionProbe(before: AgentDeleteProbe, after: AgentDeleteProbe): boolean {
  if (before.kind !== after.kind) return false
  if (before.kind === 'directory') return after.kind === 'directory' && before.empty === after.empty && before.entries === after.entries
  if (after.kind !== 'file') return false
  if (before.isSymlink !== after.isSymlink) return false
  if (before.sha256 !== null && after.sha256 !== null) return before.sha256 === after.sha256
  return before.size === after.size && before.mtimeMs === after.mtimeMs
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
  const relativeDir = requestedPath && !isAgentSelfPath(requestedPath) ? normalizeAgentRelativePath(requestedPath) : ''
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
  // 项目根（空路径）必然是目录：直接给可执行的下一步，不让它变成「path is required」。
  if (!target.path) throw new AgentToolError('FILE_ERROR', `${rawPath} is a directory; use list_files to list it`)
  const label = target.path
  const state = await readTargetState(target, context)
  if (!state) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist`)
  const requestedStart = Number(args.startLine)
  const requestedEnd = Number(args.endLine)
  const hasRange = Number.isFinite(requestedStart) || Number.isFinite(requestedEnd)
  const tail = args.tail === true
  const requestedCount = Number(args.count)
  const totalLines = state.totalLines
  if (totalLines === 0) {
    // 空文件没有任何行可读：回 startLine/endLine = 0，而不是「lines 1-1 of 0」这种看起来有内容的回执。
    return { ok: true, summary: `Read ${label} (empty file)`, data: { path: label, sha256: state.sha256, size: state.size, mtimeMs: state.mtimeMs, totalLines, startLine: 0, endLine: 0, truncated: false, content: '' } }
  }
  // 越界读取不再静默回空内容：空字符串会让模型误以为文件是空的。
  if (Number.isFinite(requestedStart) && Math.trunc(requestedStart) > totalLines) {
    throw new AgentToolError('INVALID_ARGS', `${label} has ${totalLines} line(s); startLine=${Math.trunc(requestedStart)} is past the end of the file`, { totalLines, startLine: Math.trunc(requestedStart) })
  }
  let startLine = Number.isFinite(requestedStart) ? Math.max(1, Math.trunc(requestedStart)) : 1
  let endLine = Number.isFinite(requestedEnd) ? Math.min(totalLines, Math.trunc(requestedEnd)) : startLine + MAX_READ_LINES - 1
  if (tail) {
    // 尾部窗口：查大文件收尾/追加场景时不必先花一次读取探 totalLines。
    const windowSize = Number.isFinite(requestedCount) ? Math.min(MAX_READ_LINES, Math.max(1, Math.trunc(requestedCount))) : MAX_READ_LINES
    endLine = Number.isFinite(requestedEnd) ? Math.min(totalLines, Math.max(1, Math.trunc(requestedEnd))) : totalLines
    startLine = Math.max(1, endLine - windowSize + 1)
  } else if (!hasRange) {
    startLine = 1
    endLine = Math.min(totalLines, MAX_READ_LINES)
  }
  if (endLine < startLine) endLine = startLine
  // 窗口读到文件末尾时把结尾换行带回来：content 才能原样回写，不会默默吃掉尾随换行。
  const allLines = state.content.split('\n')
  const sliceEnd = endLine >= totalLines && state.content.endsWith('\n') ? allLines.length : endLine
  let content = allLines.slice(startLine - 1, sliceEnd).join('\n')
  let truncated = endLine < totalLines || content.length > MAX_READ_CONTENT_CHARS
  if (content.length > MAX_READ_CONTENT_CHARS) {
    // 尾部读取要的是末尾，截断必须砍开头而不是砍结尾。
    content = tail ? content.slice(content.length - MAX_READ_CONTENT_CHARS) : content.slice(0, MAX_READ_CONTENT_CHARS)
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
  const searchOptions = { includeGlobs, caseSensitive, regex, filesOnly, exclusions: context.exclusions }
  let result: Awaited<ReturnType<typeof searchProjectText>>
  // 不传 path 与传 `.` / `./` 这类「指向项目自己」的写法是同一个语义，都按项目根搜；
  // 否则 normalizeAgentRelativePath 会把 `.` 归一成空串并报 path is required（答非所问）。
  if (!rawPath || isAgentSelfPath(rawPath)) {
    result = await searchProjectText(context.projectPath, query, searchOptions)
  } else {
    const absolute = path.isAbsolute(rawPath) ? rawPath : path.resolve(context.projectPath, normalizeAgentRelativePath(rawPath))
    const access = await resolveFileAccess(absolute, 'read', accessInput(context))
    if (access.kind === 'deny') throw new AgentToolError('PATH_DENIED', access.reason)
    if (access.kind === 'approval') throw new AgentToolError('PATH_DENIED', 'searching outside the project and home directory is not allowed')
    // access.target 是 realpath：项目目录经 junction/符号链接打开时，要拿真实路径对齐才能算出项目相对前缀。
    const projectRoot = await realProjectPath(context.projectPath)
    if (await isRegularFile(access.target)) {
      // path 指到具体文件时直接搜这一个文件，不必先 read_file 把全文读进来。
      result = await searchFileText(access.target, query, { ...searchOptions, displayPrefix: searchDisplayPrefix(path.dirname(access.target), projectRoot) })
    } else {
      result = await searchAbsoluteText(access.target, query, { ...searchOptions, displayPrefix: searchDisplayPrefix(access.target, projectRoot) })
    }
  }
  return {
    ok: true,
    summary: formatSearchResultSummary(locale, { query, regex, filesOnly, result }),
    detail: truncateDetail(result.matches.join('\n')),
    data: {
      matches: result.matches,
      totalMatches: result.totalMatches,
      fileCount: result.fileCount,
      limited: result.limited,
    },
  }
}

/** 结果路径前缀：项目内用项目相对路径，项目外用绝对路径，两者都能直接喂回 read_file。 */
function searchDisplayPrefix(targetDir: string, projectPath: string): string {
  const relative = path.relative(projectPath, targetDir)
  if (!relative) return ''
  if (relative.startsWith('..') || path.isAbsolute(relative)) return targetDir.split(path.sep).join('/')
  return relative.split(path.sep).join('/')
}

async function isRegularFile(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile()
  } catch {
    // 不存在等异常交给下游搜索分派报错，这里只负责区分文件与目录。
    return false
  }
}

async function realProjectPath(projectPath: string): Promise<string> {
  try {
    return await realpath(projectPath)
  } catch {
    return projectPath
  }
}

/** 摘要文案纯函数化（含 0 命中提示），文件列表模式与命中模式共用同一套判定，便于单测。 */
export function formatSearchResultSummary(locale: LocalAgentLocale, input: { query: string; regex: boolean; filesOnly: boolean; result: { totalMatches: number; fileCount: number; matches: string[]; limited: boolean } }): string {
  const { query, regex, filesOnly, result } = input
  const base = filesOnly ? translateMain(locale, result.limited ? 'localAgent.search.filesOnlyLimited' : 'localAgent.search.filesOnly', { files: result.fileCount }) : formatSearchSummary(locale, { totalMatches: result.totalMatches, fileCount: result.fileCount, shown: result.matches.length, limited: result.limited })
  // 纯文本查询带正则元字符时，0 命中很像“项目里没有”——不提示就会被误判成后者。
  if (regex || result.totalMatches > 0 || !hasRegexMetacharacters(query)) return base
  return `${base} · ${translateMain(locale, 'localAgent.search.fixedStringHint')}`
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
    // 磁盘字节哈希（新文件无 BOM，等于内容的 UTF-8 字节），与后续 read_file 回执同口径。
    const createdSha256 = diskSha256(content, false)
    const diff = buildTextDiff(null, content)
    return {
      ok: true,
      summary: `Created ${label} (+${diff.added})`,
      detail: truncateDetail(diff.detail),
      data: { ok: true, path: label, sha256: createdSha256, size: written.size },
      change: { seq, scope: target.scope, path: label, kind: 'create', beforeSha: null, afterSha: createdSha256, added: diff.added, removed: 0 },
    }
  }

  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist; use mode=create for new files`)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${label} requires expectedSha256; read the file first`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${label} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  // 覆盖保留文件自身的换行风格：模型给 LF 也不会把整篇 CRLF 翻掉（BOM 由写盘层保留）。
  const nextContent = normalizeTextEol(content, detectTextEol(current.content))
  if (current.content === nextContent) {
    return { ok: true, summary: `${label} is unchanged`, data: { ok: true, path: label, sha256: current.sha256, unchanged: true } }
  }
  const nextSha256 = diskSha256(nextContent, current.hadBom)
  // 写执行时再校验一次 sha（读→算 diff→写之间的窗口），并原子替换。
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: current.content }, context)
  if (target.scope === 'absolute') await writeAbsoluteTextFileChecked(target.target as string, nextContent, expectedSha256)
  else await writeTextFileChecked(context.projectPath, label, nextContent, expectedSha256)
  const diff = buildTextDiff(current.content, nextContent)
  return {
    ok: true,
    summary: `Wrote ${label} (+${diff.added}/-${diff.removed})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: label, sha256: nextSha256, added: diff.added, removed: diff.removed },
    change: { seq, scope: target.scope, path: label, kind: 'overwrite', beforeSha: current.sha256, afterSha: nextSha256, added: diff.added, removed: diff.removed },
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
  // 匹配走 LF 视图（oldText 写 LF 也能命中 CRLF 文件），写回统一用文件自身的换行风格。
  const eol = detectTextEol(current.content)
  let work = current.content
  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index]
    const { text: lfWork, indexOf } = toLfTextWithIndexMap(work)
    const lfOld = toLfText(edit.oldText)
    const occurrenceCount = countOccurrences(lfWork, lfOld)
    if (occurrenceCount === 0) throw new AgentToolError('NO_MATCH', `edits[${index}].oldText was not found in ${label}; read the file again and copy the exact text (CRLF/LF differences are tolerated, other whitespace is not)`, { editIndex: index })
    if (occurrenceCount > 1) throw new AgentToolError('MULTIPLE_MATCHES', `edits[${index}].oldText matched ${occurrenceCount} times in ${label}; include more surrounding context`, { editIndex: index, occurrenceCount })
    const matchedAt = lfWork.indexOf(lfOld)
    const matchStart = indexOf[matchedAt]
    const matchEnd = indexOf[matchedAt + lfOld.length - 1] + 1
    // 命中从 CRLF 的 LF 开始时，把前面的 CR 一并纳入替换范围，避免留下悬空的 CR。
    const start = matchStart > 0 && work[matchStart] === '\n' && work[matchStart - 1] === '\r' ? matchStart - 1 : matchStart
    work = `${work.slice(0, start)}${normalizeTextEol(edit.newText, eol)}${work.slice(matchEnd)}`
  }
  if (work === current.content) {
    return { ok: true, summary: `${label} is unchanged`, data: { ok: true, path: label, sha256: current.sha256, unchanged: true } }
  }
  if (Buffer.byteLength(work, 'utf8') > context.maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  const nextSha256 = diskSha256(work, current.hadBom)
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: current.content }, context)
  if (target.scope === 'absolute') await writeAbsoluteTextFileChecked(target.target as string, work, expectedSha256)
  else await writeTextFileChecked(context.projectPath, label, work, expectedSha256)
  const diff = buildTextDiff(current.content, work)
  return {
    ok: true,
    summary: `Edited ${label} (${edits.length} replacement${edits.length === 1 ? '' : 's'}, +${diff.added}/-${diff.removed})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: label, sha256: nextSha256, added: diff.added, removed: diff.removed, applied: edits.length, eol: eol === '\r\n' ? 'CRLF' : 'LF' },
    change: { seq, scope: target.scope, path: label, kind: 'overwrite', beforeSha: current.sha256, afterSha: nextSha256, added: diff.added, removed: diff.removed },
  }
}

/**
 * 局部补丁：只传增量，不传全文。
 * 大文件的追加/按行号编辑走这里，正文留在主进程，模型上下文里只有改动本身。
 */
async function patchFile(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const rawPath = requirePathArg(args)
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  const target = await resolveWritePath(rawPath, context)
  const label = target.path
  const ops = parseFilePatchOps(args.ops)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${label} requires expectedSha256; read the file first`)
  const current = await readTargetState(target, context)
  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist; use write_file mode=create for new files`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${label} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  const patched = applyFilePatch(current.content, ops)
  if (!patched.changed) {
    return { ok: true, summary: `${label} is unchanged`, data: { ok: true, path: label, sha256: current.sha256, unchanged: true } }
  }
  if (Buffer.byteLength(patched.content, 'utf8') > context.maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: current.content }, context)
  if (target.scope === 'absolute') await writeAbsoluteTextFileChecked(target.target as string, patched.content, expectedSha256)
  else await writeTextFileChecked(context.projectPath, label, patched.content, expectedSha256)
  const diff = buildTextDiff(current.content, patched.content)
  const totalLines = patched.totalLines
  const eol = patched.eol === '\r\n' ? 'CRLF' : 'LF'
  const nextSha256 = diskSha256(patched.content, current.hadBom)
  return {
    ok: true,
    summary: `Patched ${label} (${ops.length} op${ops.length === 1 ? '' : 's'}, +${diff.added}/-${diff.removed}, now ${totalLines} lines, ${eol})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: label, sha256: nextSha256, added: diff.added, removed: diff.removed, applied: ops.length, totalLines, eol },
    change: { seq, scope: target.scope, path: label, kind: 'overwrite', beforeSha: current.sha256, afterSha: nextSha256, added: diff.added, removed: diff.removed },
  }
}

const MAX_EDIT_FILE_EDITS = 50

type EditFileEdit =
  | { op: 'replace'; oldText: string; newText: string }
  | { op: 'delete'; oldText: string }
  | { op: 'insert'; position: 'before' | 'after'; content: string; anchor?: string; atLine?: number }
  | { op: 'append'; content: string }
  | { op: 'replaceRange'; startLine: number; endLine: number; content: string }
  | { op: 'deleteRange'; startLine: number; endLine: number }

function editString(value: unknown, field: string, index: number, allowEmpty = true): string {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    throw new AgentToolError('INVALID_ARGS', `edits[${index}].${field} must be ${allowEmpty ? 'a string' : 'a non-empty string'}`, { editIndex: index })
  }
  return value
}

function editLine(value: unknown, field: string, index: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new AgentToolError('INVALID_ARGS', `edits[${index}].${field} must be a positive integer line number`, { editIndex: index })
  }
  return value
}

/** 校验并规范化 edit_file 的 edits：结构不合法整体拒绝，不做部分应用。 */
export function parseEditFileEdits(value: unknown): EditFileEdit[] {
  if (!Array.isArray(value) || value.length === 0) throw new AgentToolError('INVALID_ARGS', 'edits must be a non-empty array', { missing: ['edits'] })
  if (value.length > MAX_EDIT_FILE_EDITS) throw new AgentToolError('INVALID_ARGS', `edits supports at most ${MAX_EDIT_FILE_EDITS} edits per call`)
  return value.map((raw, index): EditFileEdit => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AgentToolError('INVALID_ARGS', `edits[${index}] must be an object`, { editIndex: index })
    const item = raw as Record<string, unknown>
    switch (item.op) {
      case 'replace':
        return { op: 'replace', oldText: editString(item.oldText, 'oldText', index, false), newText: editString(item.newText, 'newText', index) }
      case 'delete':
        return { op: 'delete', oldText: editString(item.oldText, 'oldText', index, false) }
      case 'insert': {
        if (item.position !== 'before' && item.position !== 'after') throw new AgentToolError('INVALID_ARGS', `edits[${index}].position must be "before" or "after"`, { editIndex: index })
        const content = editString(item.content, 'content', index)
        const hasAnchor = typeof item.anchor === 'string' && item.anchor.length > 0
        const hasLine = item.atLine !== undefined
        if (hasAnchor === hasLine) throw new AgentToolError('INVALID_ARGS', `edits[${index}] (insert) needs exactly one locator: anchor or atLine`, { editIndex: index })
        if (hasAnchor) return { op: 'insert', position: item.position, content, anchor: item.anchor as string }
        return { op: 'insert', position: item.position, content, atLine: editLine(item.atLine, 'atLine', index) }
      }
      case 'append':
        return { op: 'append', content: editString(item.content, 'content', index) }
      case 'replaceRange': {
        const startLine = editLine(item.startLine, 'startLine', index)
        const endLine = editLine(item.endLine, 'endLine', index)
        if (endLine < startLine) throw new AgentToolError('INVALID_ARGS', `edits[${index}].endLine must not be smaller than startLine`, { editIndex: index })
        return { op: 'replaceRange', startLine, endLine, content: editString(item.content, 'content', index) }
      }
      case 'deleteRange': {
        const startLine = editLine(item.startLine, 'startLine', index)
        const endLine = editLine(item.endLine, 'endLine', index)
        if (endLine < startLine) throw new AgentToolError('INVALID_ARGS', `edits[${index}].endLine must not be smaller than startLine`, { editIndex: index })
        return { op: 'deleteRange', startLine, endLine }
      }
      default:
        throw new AgentToolError('INVALID_ARGS', `edits[${index}].op must be one of replace, delete, insert, append, replaceRange, deleteRange`, { editIndex: index })
    }
  })
}

interface EditFileLineMap {
  /** 每行（1-based 下标减 1）在原文里的起始偏移。 */
  starts: number[]
  /** 每行结束后的偏移：包含行尾换行符（最后一行的结束即文件末尾）。 */
  ends: number[]
  totalLines: number
}

/** 行偏移口径与 read_file / patch_file 一致：结尾换行不额外算一行，空文件 0 行。 */
function buildEditFileLineMap(content: string): EditFileLineMap {
  if (content.length === 0) return { starts: [], ends: [], totalLines: 0 }
  const endsWithNewline = content.endsWith('\n')
  const lines = content.split('\n')
  if (endsWithNewline) lines.pop()
  const starts: number[] = []
  const ends: number[] = []
  let offset = 0
  for (let index = 0; index < lines.length; index += 1) {
    starts.push(offset)
    offset += lines[index].length
    if (index < lines.length - 1 || endsWithNewline) {
      // offset 指向本行后的 \n：结束偏移跨过它，下一次从下一行开头继续。
      ends.push(offset + 1)
      offset += 1
    } else {
      ends.push(offset)
    }
  }
  return { starts, ends, totalLines: lines.length }
}

/** 把一段新内容转成目标换行风格；末尾换行由调用方按“是否消费了原行尾”补，这里不重复。 */
function normalizeEditBlock(text: string, eol: '\n' | '\r\n'): string {
  const lf = toLfText(text)
  const stripped = lf.endsWith('\n') ? lf.slice(0, -1) : lf
  return eol === '\n' ? stripped : stripped.replace(/\n/g, '\r\n')
}

/** 锚点唯一命中：与 replace_in_file 同一套 CRLF/LF 容错与下标映射，返回原文绝对区间。 */
function resolveEditAnchor(content: string, text: string, index: number, label: string): { start: number; end: number } {
  const { text: lfWork, indexOf } = toLfTextWithIndexMap(content)
  const lfAnchor = toLfText(text)
  const occurrenceCount = countOccurrences(lfWork, lfAnchor)
  if (occurrenceCount === 0) {
    throw new AgentToolError('NO_MATCH', `edits[${index}].oldText/anchor was not found in ${label}; read the file again and copy the exact text (CRLF/LF differences are tolerated, other whitespace is not)`, { editIndex: index })
  }
  if (occurrenceCount > 1) {
    throw new AgentToolError('MULTIPLE_MATCHES', `edits[${index}].oldText/anchor matched ${occurrenceCount} times in ${label}; include more surrounding context`, { editIndex: index, occurrenceCount })
  }
  const matchedAt = lfWork.indexOf(lfAnchor)
  let start = indexOf[matchedAt]
  const end = indexOf[matchedAt + lfAnchor.length - 1] + 1
  // 命中从 CRLF 的 LF 开始时，把前面的 CR 一并纳入，避免留下悬空的 CR。
  if (start > 0 && content[start] === '\n' && content[start - 1] === '\r') start -= 1
  return { start, end }
}

function lineIndexAtOffset(lineMap: EditFileLineMap, offset: number): number {
  let low = 0
  let high = lineMap.starts.length - 1
  let found = 0
  while (low <= high) {
    const mid = (low + high) >> 1
    if (lineMap.starts[mid] <= offset) {
      found = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return found + 1
}

interface ResolvedEditFileEdit {
  index: number
  start: number
  end: number
  text: string
}

/**
 * 把 edit_file 的所有 op 统一折算成「基于 expectedSha256 那一版的原文区间替换」：
 * 锚点 op 用文本定位、行号 op 用行偏移定位，二者落在同一坐标系里，因此一次调用内顺序无关，
 * 混合使用时也不会因为前一个 op 改了行数而错位。
 */
function applyEditFileEdits(content: string, edits: readonly EditFileEdit[], label: string): { content: string; changed: boolean; eol: '\n' | '\r\n'; totalLines: number } {
  const eol = detectTextEol(content)
  const lineMap = buildEditFileLineMap(content)
  const resolved: ResolvedEditFileEdit[] = []

  const pushRange = (index: number, start: number, end: number, text: string): void => {
    resolved.push({ index, start, end, text })
  }
  const pushInsert = (index: number, position: number, block: string): void => {
    if (!block) return
    const needsLeading = position > 0 && content[position - 1] !== '\n'
    const needsTrailing = position < content.length || content.endsWith('\n')
    resolved.push({ index, start: position, end: position, text: `${needsLeading ? eol : ''}${block}${needsTrailing ? eol : ''}` })
  }
  const assertLine = (index: number, value: number, field: string): void => {
    if (value > lineMap.totalLines) {
      throw new AgentToolError('INVALID_ARGS', `edits[${index}].${field}=${value} is past the end of ${label} (${lineMap.totalLines} line(s)); read the file again before editing`, { editIndex: index, totalLines: lineMap.totalLines })
    }
  }

  edits.forEach((edit, index) => {
    if (lineMap.totalLines === 0 && edit.op !== 'append') {
      throw new AgentToolError('INVALID_ARGS', `edits[${index}] targets a line but ${label} is empty; an empty file accepts op=append only`, { editIndex: index, totalLines: 0 })
    }
    switch (edit.op) {
      case 'replace': {
        const range = resolveEditAnchor(content, edit.oldText, index, label)
        pushRange(index, range.start, range.end, normalizeTextEol(edit.newText, eol))
        break
      }
      case 'delete': {
        const range = resolveEditAnchor(content, edit.oldText, index, label)
        pushRange(index, range.start, range.end, '')
        break
      }
      case 'append':
        pushInsert(index, content.length, normalizeEditBlock(edit.content, eol))
        break
      case 'insert': {
        let position: number
        if (edit.anchor !== undefined) {
          const range = resolveEditAnchor(content, edit.anchor, index, label)
          const firstLine = lineIndexAtOffset(lineMap, range.start)
          const lastLine = lineIndexAtOffset(lineMap, range.end - 1)
          position = edit.position === 'before' ? lineMap.starts[firstLine - 1] : lineMap.ends[lastLine - 1]
        } else {
          const atLine = edit.atLine as number
          assertLine(index, atLine, 'atLine')
          position = edit.position === 'before' ? lineMap.starts[atLine - 1] : lineMap.ends[atLine - 1]
        }
        pushInsert(index, position, normalizeEditBlock(edit.content, eol))
        break
      }
      case 'replaceRange': {
        assertLine(index, edit.startLine, 'startLine')
        assertLine(index, edit.endLine, 'endLine')
        const start = lineMap.starts[edit.startLine - 1]
        const end = lineMap.ends[edit.endLine - 1]
        const block = normalizeEditBlock(edit.content, eol)
        const consumedNewline = end > start && content[end - 1] === '\n'
        pushRange(index, start, end, `${block}${block && consumedNewline ? eol : ''}`)
        break
      }
      case 'deleteRange': {
        assertLine(index, edit.startLine, 'startLine')
        assertLine(index, edit.endLine, 'endLine')
        pushRange(index, lineMap.starts[edit.startLine - 1], lineMap.ends[edit.endLine - 1], '')
        break
      }
      default:
        break
    }
  })

  // 区间不允许重叠；插入点落在某个替换区间内部时两个 op 互相矛盾，直接拒绝。
  const ranges = resolved.filter((edit) => edit.end > edit.start).sort((a, b) => a.start - b.start)
  for (let index = 1; index < ranges.length; index += 1) {
    if (ranges[index].start < ranges[index - 1].end) {
      throw new AgentToolError('INVALID_ARGS', `edits[${ranges[index].index}] overlaps edits[${ranges[index - 1].index}]; merge them into one edit or split the call`, { editIndex: ranges[index].index, overlapsWith: ranges[index - 1].index })
    }
  }
  for (const edit of resolved) {
    if (edit.start !== edit.end) continue
    for (const range of ranges) {
      if (edit.start > range.start && edit.start < range.end) {
        throw new AgentToolError('INVALID_ARGS', `edits[${edit.index}] inserts inside the range of edits[${range.index}]; merge them into one edit or split the call`, { editIndex: edit.index, insideRangeOf: range.index })
      }
    }
  }

  const ordered = [...resolved].sort((a, b) => a.start - b.start || a.end - a.start - (b.end - b.start) || a.index - b.index)
  let cursor = 0
  let result = ''
  for (const edit of ordered) {
    if (edit.start < cursor) {
      // 已验证的区间不会重叠；同点插入已在排序里排到替换之前，这里只做兜底拼接。
      result += edit.text
      continue
    }
    result += content.slice(cursor, edit.start) + edit.text
    cursor = edit.end
  }
  result += content.slice(cursor)
  return { content: result, changed: result !== content, eol, totalLines: countTextLines(result) }
}

async function editFile(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const rawPath = requirePathArg(args)
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  const target = await resolveWritePath(rawPath, context)
  const label = target.path
  const edits = parseEditFileEdits(args.edits)
  const expectedSha256 = typeof args.expectedSha256 === 'string' ? args.expectedSha256.trim() : ''
  if (!expectedSha256) throw new AgentToolError('PRECONDITION_FAILED', `${label} requires expectedSha256; read the file first`)
  const current = await readTargetState(target, context)
  if (!current) throw new AgentToolError('FILE_NOT_FOUND', `${label} does not exist; use write_file mode=create for new files`)
  if (current.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${label} changed since it was read; re-read the file, understand the difference, then retry`, { currentSha256: current.sha256, expectedSha256 })
  }
  const result = applyEditFileEdits(current.content, edits, label)
  if (!result.changed) {
    return { ok: true, summary: `${label} is unchanged`, data: { ok: true, path: label, sha256: current.sha256, unchanged: true } }
  }
  if (Buffer.byteLength(result.content, 'utf8') > context.maxFileWriteBytes) throw new AgentToolError('TOO_LARGE', 'content exceeds the configured write limit')
  const nextSha256 = diskSha256(result.content, current.hadBom)
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: current.content }, context)
  if (target.scope === 'absolute') await writeAbsoluteTextFileChecked(target.target as string, result.content, expectedSha256)
  else await writeTextFileChecked(context.projectPath, label, result.content, expectedSha256)
  const diff = buildTextDiff(current.content, result.content)
  const eol = result.eol === '\r\n' ? 'CRLF' : 'LF'
  return {
    ok: true,
    summary: `Edited ${label} (${edits.length} edit${edits.length === 1 ? '' : 's'}, +${diff.added}/-${diff.removed}, now ${result.totalLines} lines, ${eol})`,
    detail: truncateDetail(diff.detail),
    data: { ok: true, path: label, sha256: nextSha256, added: diff.added, removed: diff.removed, applied: edits.length, totalLines: result.totalLines, eol },
    change: { seq, scope: target.scope, path: label, kind: 'overwrite', beforeSha: current.sha256, afterSha: nextSha256, added: diff.added, removed: diff.removed },
  }
}

async function deleteFile(args: Record<string, unknown>, context: FileToolContext): Promise<BuiltinToolResult> {
  const rawPath = requirePathArg(args)
  if (!rawPath) throw new AgentToolError('INVALID_ARGS', 'path is required')
  const target = await resolveDeletePath(rawPath, context)
  const label = target.path
  const absolute = target.scope === 'absolute'
  // 越界删除先确认，避免在用户批准前就读取范围外的文件内容。
  if (target.requiresApproval) {
    if (!context.requestFileWrite) {
      throw new AgentToolError('PATH_DENIED', 'this delete needs user approval, which is unavailable in this run')
    }
    if (!(await context.requestFileWrite({ path: label, operation: 'delete' }))) {
      throw new AgentToolError('REJECTED', 'the user rejected this delete')
    }
  }
  const probe = absolute ? await probeAbsoluteDeletion(target.target as string) : await probeProjectDeletion(context.projectPath, label)
  if (probe.kind === 'directory' && !probe.empty) {
    throw new AgentToolError('DIRECTORY_NOT_EMPTY', `${label} is a non-empty directory; deleting it recursively needs run_command and user approval`, { entries: probe.entries })
  }
  // 项目/主目录内的二进制或超大文件删了不可撤销，单独确认一次；临时目录保持免确认。
  const permanent = probe.kind === 'file' && !probe.isSymlink && probe.content === null && !(absolute && isSystemTempPath(target.target as string))
  if (!target.requiresApproval && permanent) {
    if (!context.requestFileWrite) {
      throw new AgentToolError('PATH_DENIED', 'deleting a file that cannot be backed up needs user approval, which is unavailable in this run')
    }
    const approvalPath = absolute ? label : path.resolve(context.projectPath, label)
    if (!(await context.requestFileWrite({ path: approvalPath, operation: 'delete', permanent: true }))) {
      throw new AgentToolError('REJECTED', 'the user rejected this delete')
    }
  }
  // 审批期间文件可能被外部/其他 run 改写：删除前重新探测，内容变了就停，避免备份与删掉的内容不一致。
  const latest = absolute ? await probeAbsoluteDeletion(target.target as string) : await probeProjectDeletion(context.projectPath, label)
  if (!sameDeletionProbe(probe, latest)) {
    throw new AgentToolError('FILE_CHANGED', `${label} changed before it could be deleted; inspect it and retry`, {
      ...(latest.kind === 'file' && latest.sha256 ? { currentSha256: latest.sha256 } : {}),
    })
  }
  // 先落备份（文本文件）再删：删除同样进改动列表，可撤销；二进制/超大/链接无法备份，撤销时会被跳过。
  const seq = await prepareChange({ path: label, scope: target.scope, backupContent: probe.kind === 'file' ? probe.content : null }, context)
  if (absolute) await deleteAbsoluteEntry(target.target as string, probe)
  else await deleteProjectEntry(context.projectPath, label, probe)
  const removedLines = probe.kind === 'file' ? probe.lines : 0
  const undoNote = deleteUndoNote(probe)
  const undoable = undoNote === ''
  const entryKind = probe.kind === 'directory' ? 'directory' : probe.isSymlink ? 'link' : 'file'
  return {
    ok: true,
    summary: `Deleted ${label}${probe.kind === 'directory' ? '/' : ''}${undoNote}`,
    detail: `deleted ${probe.kind === 'directory' ? 'empty directory' : probe.isSymlink ? 'symbolic link' : 'file'} ${label}`,
    data: { ok: true, path: label, kind: probe.kind, entryKind, undoable },
    change: { seq, scope: target.scope, path: label, kind: 'delete', entryKind, beforeSha: probe.kind === 'file' ? probe.sha256 : null, afterSha: '', added: 0, removed: removedLines },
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
    case 'edit_file':
      return await editFile(args, context)
    case 'replace_in_file':
      return await replaceInFile(args, context)
    case 'patch_file':
      return await patchFile(args, context)
    case 'delete_file':
      return await deleteFile(args, context)
    default:
      throw new AgentToolError('UNKNOWN_TOOL', `unknown tool: ${name}`)
  }
}
