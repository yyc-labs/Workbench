import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { TextDecoder } from 'node:util'
import { isLikelyBinaryByExtension } from '../project-file/shared'
import { resolveSystemToolCommand } from '../system-tools/system-tool-resolver'
import { gitWriteAllowed } from './file-access'
import { AgentToolError, countTextLines, normalizeAgentRelativePath, sha256Bytes } from './path-utils'

export interface AgentExclusions {
  directories: string[]
  files: string[]
}

export interface AgentTextState {
  content: string
  sha256: string
  mtimeMs: number
  size: number
  totalLines: number
  hadBom: boolean
}

const MAX_AGENT_TEXT_BYTES = 8 * 1024 * 1024
const MAX_LIST_ENTRIES = 400
const MAX_SEARCH_MATCHES = 80
const RG_TIMEOUT_MS = 20_000
const RG_MAX_BUFFER = 16 * 1024 * 1024

function ensureWithinRoot(rootRealPath: string, targetRealPath: string): void {
  if (targetRealPath === rootRealPath) return
  if (targetRealPath.startsWith(`${rootRealPath}${path.sep}`)) return
  throw new AgentToolError('PATH_DENIED', 'target path is outside the project root')
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 读图片用：项目内相对路径，或本次附件白名单里的绝对路径；都按 realpath 校验，防符号链接逃逸。 */
export async function resolveReadableFilePath(projectPath: string, rawPath: string, allowlist: readonly string[]): Promise<{ absolute: string; label: string }> {
  if (path.isAbsolute(rawPath)) {
    let real: string
    try {
      real = await fs.realpath(rawPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${rawPath} does not exist`)
      throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
    }
    let matched = false
    for (const entry of allowlist) {
      try {
        if (normalizeForCompare(await fs.realpath(entry)) === normalizeForCompare(real)) {
          matched = true
          break
        }
      } catch {
        // 附件已被移动/删除：跳过该白名单项。
      }
    }
    if (!matched) throw new AgentToolError('PATH_DENIED', 'absolute paths are only readable for files the user attached to this message')
    return { absolute: real, label: rawPath }
  }
  const relative = normalizeAgentRelativePath(rawPath)
  const root = await resolveRoot(projectPath)
  const candidate = path.resolve(root, relative)
  ensureWithinRoot(root, candidate)
  let target: string
  try {
    target = await fs.realpath(candidate)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${relative} does not exist`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  ensureWithinRoot(root, target)
  return { absolute: target, label: relative }
}

async function resolveRoot(projectPath: string): Promise<string> {
  try {
    return await fs.realpath(projectPath)
  } catch {
    throw new AgentToolError('FILE_ERROR', 'project root is not accessible')
  }
}

async function resolveExistingTarget(projectPath: string, relativePath: string): Promise<{ root: string; target: string; relative: string }> {
  const relative = normalizeAgentRelativePath(relativePath)
  const root = await resolveRoot(projectPath)
  const candidate = path.resolve(root, relative)
  ensureWithinRoot(root, candidate)
  let target: string
  try {
    target = await fs.realpath(candidate)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${relative} does not exist`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  ensureWithinRoot(root, target)
  return { root, target, relative }
}

function assertTextSize(content: string): void {
  const size = Buffer.byteLength(content, 'utf8')
  if (size > MAX_AGENT_TEXT_BYTES) {
    throw new AgentToolError('TOO_LARGE', `content is ${size} bytes; limit is ${MAX_AGENT_TEXT_BYTES} bytes`)
  }
}

export async function readTextState(projectPath: string, relativePath: string): Promise<AgentTextState | null> {
  const relative = normalizeAgentRelativePath(relativePath)
  const root = await resolveRoot(projectPath)
  const candidate = path.resolve(root, relative)
  ensureWithinRoot(root, candidate)
  let target: string
  try {
    target = await fs.realpath(candidate)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  ensureWithinRoot(root, target)
  return await readTextStateFromTarget(target, relative)
}

/**
 * 严格 UTF-8 解码（BOM 由 TextDecoder 去掉）：解码失败返回 null。
 * 不能用 buffer.toString('utf8') 兜底——GBK 文件会被换成 U+FFFD，再原样写回就等于静默毁掉正文。
 */
function decodeUtf8Strict(buffer: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return null
  }
}

async function readTextStateFromTarget(target: string, label: string): Promise<AgentTextState> {
  const stat = await fs.stat(target)
  // 目录不是「读不了的文件」而是「用错工具」：直接指出下一步该用 list_files。
  if (!stat.isFile()) throw new AgentToolError('FILE_ERROR', stat.isDirectory() ? `${label} is a directory; use list_files to list it` : `${label} is not a regular file`)
  if (stat.size > MAX_AGENT_TEXT_BYTES) throw new AgentToolError('TOO_LARGE', `${label} is larger than ${MAX_AGENT_TEXT_BYTES} bytes`)
  const buffer = await fs.readFile(target)
  if (buffer.includes(0)) throw new AgentToolError('UNSUPPORTED_FILE', `${label} is not a text file`)
  const content = decodeUtf8Strict(buffer)
  if (content === null) {
    throw new AgentToolError('UNSUPPORTED_ENCODING', `${label} is not valid UTF-8 text (it may be GBK/GB18030); convert it to UTF-8 with a script and run_command before reading or editing`, { path: label })
  }
  return {
    content,
    // 磁盘字节哈希：BOM 与换行风格都算在内，读、写、撤销、drift 回读都在同一坐标系上。
    sha256: sha256Bytes(buffer),
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    totalLines: countTextLines(content),
    hadBom: buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf,
  }
}

/** 用户本次运行显式附带的项目外文件：按绝对路径只读；白名单由调用方（文件工具）校验。 */
export async function readAbsoluteTextState(absolutePath: string): Promise<AgentTextState | null> {
  let target: string
  try {
    target = await fs.realpath(absolutePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  return await readTextStateFromTarget(target, absolutePath)
}

export async function writeTextFile(projectPath: string, relativePath: string, content: string, expectedMtimeMs?: number): Promise<{ size: number; mtimeMs: number }> {
  const state = await readTextState(projectPath, relativePath)
  if (!state) throw new AgentToolError('FILE_NOT_FOUND', `${relativePath} does not exist`)
  if (typeof expectedMtimeMs === 'number' && Math.abs(state.mtimeMs - expectedMtimeMs) > 0.001) {
    throw new AgentToolError('FILE_CHANGED', `${relativePath} changed on disk; re-read and retry`, { currentSha256: state.sha256 })
  }
  assertTextSize(content)
  const { target } = await resolveExistingTarget(projectPath, relativePath)
  const nextContent = state.hadBom ? `\uFEFF${content}` : content
  await writeFileAtomic(target, nextContent)
  const stat = await fs.stat(target)
  return { size: stat.size, mtimeMs: stat.mtimeMs }
}

/**
 * 乐观并发写：执行时重算当前文件 sha，与 expectedSha256 不符即 FILE_CHANGED。
 * 用户/IDE/其他进程在「读」与「写」之间改过文件时，Agent 覆盖不掉。
 */
export async function writeTextFileChecked(projectPath: string, relativePath: string, content: string, expectedSha256: string): Promise<{ size: number; mtimeMs: number; previous: AgentTextState }> {
  const state = await readTextState(projectPath, relativePath)
  if (!state) throw new AgentToolError('FILE_NOT_FOUND', `${relativePath} does not exist`)
  if (state.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${relativePath} changed since it was read (sha differs); re-read the file, understand the difference, then retry`, { currentSha256: state.sha256, expectedSha256, size: state.size })
  }
  assertTextSize(content)
  const { target } = await resolveExistingTarget(projectPath, relativePath)
  const nextContent = state.hadBom ? `\uFEFF${content}` : content
  await writeFileAtomic(target, nextContent)
  const stat = await fs.stat(target)
  return { size: stat.size, mtimeMs: stat.mtimeMs, previous: state }
}

/** 临时文件 + rename 的原子替换；Windows 上 rename 不覆盖已存在文件时回退 rm+rename。 */
async function writeFileAtomic(target: string, content: string): Promise<void> {
  const temporary = `${target}.agent-tmp-${process.pid}-${randomUUID()}`
  await fs.writeFile(temporary, content, { encoding: 'utf-8' })
  try {
    await fs.rename(temporary, target)
  } catch (error) {
    if (process.platform !== 'win32') {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
    }
    await fs.rm(target, { force: true }).catch(() => undefined)
    try {
      await fs.rename(temporary, target)
    } catch (retryError) {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      throw new AgentToolError('FILE_ERROR', retryError instanceof Error ? retryError.message : String(retryError))
    }
  }
}

export async function createTextFile(projectPath: string, relativePath: string, content: string): Promise<{ size: number; mtimeMs: number }> {
  return await createProjectTextFile(projectPath, relativePath, content, false)
}

/** 撤销删除专用：按备份内容重建，不套用二进制扩展名限制（备份时已确认是文本）。 */
export async function restoreProjectTextFile(projectPath: string, relativePath: string, content: string): Promise<{ size: number; mtimeMs: number }> {
  return await createProjectTextFile(projectPath, relativePath, content, true)
}

async function createProjectTextFile(projectPath: string, relativePath: string, content: string, allowBinaryExtension: boolean): Promise<{ size: number; mtimeMs: number }> {
  const relative = normalizeAgentRelativePath(relativePath)
  if (!allowBinaryExtension && isLikelyBinaryByExtension(relative)) throw new AgentToolError('UNSUPPORTED_FILE', 'cannot create a binary file')
  assertTextSize(content)
  const root = await resolveRoot(projectPath)
  const target = path.resolve(root, relative)
  ensureWithinRoot(root, target)
  await fs.mkdir(path.dirname(target), { recursive: true })
  const parentReal = await fs.realpath(path.dirname(target))
  ensureWithinRoot(root, parentReal)
  const targetReal = path.join(parentReal, path.basename(target))
  try {
    await fs.writeFile(targetReal, content, { encoding: 'utf-8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') throw new AgentToolError('FILE_EXISTS', `${relative} already exists`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  const stat = await fs.stat(targetReal)
  return { size: stat.size, mtimeMs: stat.mtimeMs }
}

export async function deleteTextFile(projectPath: string, relativePath: string): Promise<void> {
  const { target } = await resolveExistingTarget(projectPath, relativePath)
  const stat = await fs.stat(target)
  if (!stat.isFile()) throw new AgentToolError('FILE_ERROR', `${relativePath} is not a regular file`)
  await fs.unlink(target)
}

/** 绝对路径版本的乐观写：与项目内一致，写入时重算 sha 并保留 BOM。 */
export async function writeAbsoluteTextFileChecked(absolutePath: string, content: string, expectedSha256: string): Promise<{ size: number; mtimeMs: number; previous: AgentTextState }> {
  const state = await readAbsoluteTextState(absolutePath)
  if (!state) throw new AgentToolError('FILE_NOT_FOUND', `${absolutePath} does not exist`)
  if (state.sha256 !== expectedSha256) {
    throw new AgentToolError('FILE_CHANGED', `${absolutePath} changed since it was read (sha differs); re-read the file, understand the difference, then retry`, { currentSha256: state.sha256, expectedSha256, size: state.size })
  }
  assertTextSize(content)
  const target = await fs.realpath(absolutePath)
  await writeFileAtomic(target, state.hadBom ? `\uFEFF${content}` : content)
  const stat = await fs.stat(target)
  return { size: stat.size, mtimeMs: stat.mtimeMs, previous: state }
}

/** 撤销用：恢复到备份内容，保留原文件 BOM。 */
export async function writeAbsoluteTextFile(absolutePath: string, content: string): Promise<{ size: number; mtimeMs: number }> {
  const state = await readAbsoluteTextState(absolutePath)
  if (!state) throw new AgentToolError('FILE_NOT_FOUND', `${absolutePath} does not exist`)
  assertTextSize(content)
  const target = await fs.realpath(absolutePath)
  await writeFileAtomic(target, state.hadBom ? `\uFEFF${content}` : content)
  const stat = await fs.stat(target)
  return { size: stat.size, mtimeMs: stat.mtimeMs }
}

export async function createAbsoluteTextFile(absolutePath: string, content: string): Promise<{ size: number; mtimeMs: number }> {
  return await createAbsoluteFile(absolutePath, content, false)
}

/** 撤销删除专用：与 restoreProjectTextFile 同理。 */
export async function restoreAbsoluteTextFile(absolutePath: string, content: string): Promise<{ size: number; mtimeMs: number }> {
  return await createAbsoluteFile(absolutePath, content, true)
}

async function createAbsoluteFile(absolutePath: string, content: string, allowBinaryExtension: boolean): Promise<{ size: number; mtimeMs: number }> {
  if (!allowBinaryExtension && isLikelyBinaryByExtension(absolutePath)) throw new AgentToolError('UNSUPPORTED_FILE', 'cannot create a binary file')
  assertTextSize(content)
  const target = path.resolve(absolutePath)
  await fs.mkdir(path.dirname(target), { recursive: true })
  const parentReal = await fs.realpath(path.dirname(target))
  const targetReal = path.join(parentReal, path.basename(target))
  try {
    await fs.writeFile(targetReal, content, { encoding: 'utf-8', flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') throw new AgentToolError('FILE_EXISTS', `${absolutePath} already exists`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  const stat = await fs.stat(targetReal)
  return { size: stat.size, mtimeMs: stat.mtimeMs }
}

export async function deleteAbsoluteTextFile(absolutePath: string): Promise<void> {
  const target = await fs.realpath(absolutePath)
  const stat = await fs.stat(target)
  if (!stat.isFile()) throw new AgentToolError('FILE_ERROR', `${absolutePath} is not a regular file`)
  await fs.unlink(target)
}

/**
 * 删除探测：用 lstat 判定，最终组件是符号链接时不跟目标（删除的应是链接本身）。
 * 文本文件返回可备份内容；二进制/超大/链接返回 null 并记录原因。
 */
export type AgentDeleteProbe =
  | {
      kind: 'file'
      size: number
      mtimeMs: number
      /** true = 路径本身是符号链接/目录联接，删除只移除链接。 */
      isSymlink: boolean
      content: string | null
      sha256: string | null
      lines: number
      backupSkipped?: 'binary' | 'too-large' | 'link' | 'encoding'
    }
  | { kind: 'directory'; empty: boolean; entries: number; mtimeMs: number }

async function probeDeleteTarget(target: string): Promise<AgentDeleteProbe> {
  const stat = await fs.lstat(target)
  if (stat.isSymbolicLink()) {
    return { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isSymlink: true, content: null, sha256: null, lines: 0, backupSkipped: 'link' }
  }
  if (stat.isDirectory()) {
    const entries = await fs.readdir(target)
    return { kind: 'directory', empty: entries.length === 0, entries: entries.length, mtimeMs: stat.mtimeMs }
  }
  if (!stat.isFile()) {
    return { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isSymlink: false, content: null, sha256: null, lines: 0, backupSkipped: 'binary' }
  }
  if (stat.size > MAX_AGENT_TEXT_BYTES) {
    return { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isSymlink: false, content: null, sha256: null, lines: 0, backupSkipped: 'too-large' }
  }
  const buffer = await fs.readFile(target)
  if (buffer.includes(0)) {
    return { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isSymlink: false, content: null, sha256: null, lines: 0, backupSkipped: 'binary' }
  }
  const decoded = decodeUtf8Strict(buffer)
  if (decoded === null) {
    // 非 UTF-8 文本无法安全备份（按文本写回会破坏原始字节），只能当不可撤销处理。
    return { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isSymlink: false, content: null, sha256: sha256Bytes(buffer), lines: 0, backupSkipped: 'encoding' }
  }
  // 备份内容保留 BOM：撤销路径按原样写回，字节要与删除前一致。
  const content = buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? `\uFEFF${decoded}` : decoded
  return { kind: 'file', size: stat.size, mtimeMs: stat.mtimeMs, isSymlink: false, content, sha256: sha256Bytes(buffer), lines: countTextLines(content) }
}

/**
 * 删除目标解析：只解析父目录的真实路径（防止目录符号链接逃逸），保留最终组件本身。
 * 这样符号链接会被当作链接删除，目标文件不受影响；悬空链接也能正常识别。
 */
async function resolveDeleteTargetInRoot(projectPath: string, relativePath: string): Promise<{ target: string; relative: string }> {
  const relative = normalizeAgentRelativePath(relativePath)
  const root = await resolveRoot(projectPath)
  const candidate = path.resolve(root, relative)
  ensureWithinRoot(root, candidate)
  let parentReal: string
  try {
    parentReal = await fs.realpath(path.dirname(candidate))
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${relative} does not exist`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  ensureWithinRoot(root, parentReal)
  const target = path.join(parentReal, path.basename(candidate))
  try {
    await fs.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${relative} does not exist`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  return { target, relative }
}

async function resolveAbsoluteDeleteTarget(absolutePath: string): Promise<string> {
  const resolved = path.resolve(absolutePath)
  let parentReal: string
  try {
    parentReal = await fs.realpath(path.dirname(resolved))
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${absolutePath} does not exist`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  const target = path.join(parentReal, path.basename(resolved))
  try {
    await fs.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new AgentToolError('FILE_NOT_FOUND', `${absolutePath} does not exist`)
    throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
  }
  return target
}

/** 项目内删除前探测（绝对路径同样的规则）：不存在直接报错，不静默当成功。 */
export async function probeProjectDeletion(projectPath: string, relativePath: string): Promise<AgentDeleteProbe> {
  const { target } = await resolveDeleteTargetInRoot(projectPath, relativePath)
  return await probeDeleteTarget(target)
}

export async function probeAbsoluteDeletion(absolutePath: string): Promise<AgentDeleteProbe> {
  return await probeDeleteTarget(await resolveAbsoluteDeleteTarget(absolutePath))
}

/** Windows 上目录符号链接/联接不能用 unlink 移除，退回 rmdir（只移除链接本身）。 */
async function removeEntry(target: string, probe: AgentDeleteProbe): Promise<void> {
  if (probe.kind === 'directory') {
    await fs.rmdir(target)
    return
  }
  if (!probe.isSymlink) {
    await fs.unlink(target)
    return
  }
  try {
    await fs.unlink(target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EISDIR')) {
      try {
        await fs.rmdir(target)
        return
      } catch {
        // 退回 rmdir 也失败时抛出原始 unlink 错误，保留可读信息。
      }
    }
    throw error
  }
}

/** 删除文件或空目录；非空目录必须拒绝（递归删除只能走 run_command 的审批路径）。 */
export async function deleteProjectEntry(projectPath: string, relativePath: string, probe: AgentDeleteProbe): Promise<void> {
  const { target } = await resolveDeleteTargetInRoot(projectPath, relativePath)
  await removeEntry(target, probe)
}

export async function deleteAbsoluteEntry(absolutePath: string, probe: AgentDeleteProbe): Promise<void> {
  await removeEntry(await resolveAbsoluteDeleteTarget(absolutePath), probe)
}

function exclusionSets(exclusions: AgentExclusions): { directories: Set<string>; files: Set<string> } {
  return { directories: new Set(exclusions.directories), files: new Set(exclusions.files) }
}

export function isWritablePath(relativePath: string, exclusions: AgentExclusions): { writable: boolean; reason?: string } {
  const sets = exclusionSets(exclusions)
  const segments = relativePath.split('/')
  const fileName = segments[segments.length - 1] ?? ''
  const gitIndex = segments.indexOf('.git')
  if (gitIndex >= 0) {
    // .git 内部只放行 hooks/info/config/description；其余（不可变对象库等）拒绝。
    if (!gitWriteAllowed(segments.slice(gitIndex + 1))) {
      return { writable: false, reason: 'writing inside .git is limited to hooks/, info/, config and description' }
    }
    return { writable: true }
  }
  if (segments.some((segment) => sets.directories.has(segment)) || sets.files.has(fileName)) {
    return { writable: false, reason: 'this path is excluded by project settings' }
  }
  return { writable: true }
}

export async function listDirectoryEntries(projectPath: string, relativeDir: string, depth: number, exclusions: AgentExclusions): Promise<{ entries: string[]; truncated: boolean }> {
  const root = await resolveRoot(projectPath)
  const normalizedDir = relativeDir ? normalizeAgentRelativePath(relativeDir) : ''
  const start = normalizedDir ? path.resolve(root, normalizedDir) : root
  ensureWithinRoot(root, start)
  let startReal: string
  try {
    startReal = await fs.realpath(start)
  } catch {
    throw new AgentToolError('FILE_NOT_FOUND', `${normalizedDir || '.'} does not exist`)
  }
  ensureWithinRoot(root, startReal)
  const stat = await fs.stat(startReal)
  if (!stat.isDirectory()) throw new AgentToolError('FILE_ERROR', `${normalizedDir || '.'} is not a directory`)
  return await walkDirectoryEntries(startReal, root, depth, exclusions)
}

/** 项目外目录列举：展示路径相对请求目录本身。 */
export async function listAbsoluteDirectoryEntries(absoluteDir: string, depth: number, exclusions: AgentExclusions): Promise<{ entries: string[]; truncated: boolean }> {
  let startReal: string
  try {
    startReal = await fs.realpath(absoluteDir)
  } catch {
    throw new AgentToolError('FILE_NOT_FOUND', `${absoluteDir} does not exist`)
  }
  const stat = await fs.stat(startReal)
  if (!stat.isDirectory()) throw new AgentToolError('FILE_ERROR', `${absoluteDir} is not a directory`)
  return await walkDirectoryEntries(startReal, startReal, depth, exclusions)
}

async function walkDirectoryEntries(startReal: string, displayBase: string, depth: number, exclusions: AgentExclusions): Promise<{ entries: string[]; truncated: boolean }> {
  const sets = exclusionSets(exclusions)
  const maxDepth = Math.min(4, Math.max(1, Math.trunc(depth)))
  const entries: string[] = []
  let truncated = false

  async function walk(directory: string, level: number): Promise<void> {
    if (truncated) return
    let children: Array<{ name: string; isDirectory(): boolean }>
    try {
      children = await fs.readdir(directory, { withFileTypes: true })
    } catch (error) {
      throw new AgentToolError('FILE_ERROR', error instanceof Error ? error.message : String(error))
    }
    children.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    for (const child of children) {
      if (entries.length >= MAX_LIST_ENTRIES) {
        truncated = true
        return
      }
      if (child.isDirectory() && sets.directories.has(child.name)) continue
      if (!child.isDirectory() && sets.files.has(child.name)) continue
      const relative = path.relative(displayBase, path.join(directory, child.name)).split(path.sep).join('/')
      entries.push(child.isDirectory() ? `${relative}/` : relative)
      if (child.isDirectory() && level < maxDepth) {
        await walk(path.join(directory, child.name), level + 1)
      }
    }
  }

  await walk(startReal, 1)
  return { entries, truncated }
}

function rgExcludeGlobs(exclusions: AgentExclusions): string[] {
  const globs = new Set<string>(['!**/.git/**'])
  for (const directory of exclusions.directories) globs.add(`!**/${directory}/**`)
  for (const file of exclusions.files) globs.add(`!**/${file}`)
  // 每个模式都必须带 --glob：裸模式会被 rg 当成路径参数，Windows 上直接报路径语法错误。
  return [...globs].flatMap((glob) => ['--glob', glob])
}

export interface SearchTextOptions {
  includeGlobs?: string[]
  caseSensitive?: boolean
  /** true = 按正则解析 query；默认精确文本。 */
  regex?: boolean
  /** true = 只返回命中文件列表（rg -l）。 */
  filesOnly?: boolean
  exclusions: AgentExclusions
  /**
   * 结果路径前缀（项目相对或绝对）。rg 的命中路径永远相对搜索根，限定 path 搜索时
   * 不补前缀就只剩 `app/Foo.tsx` 这种半截路径，回执没法直接喂回 read_file。
   */
  displayPrefix?: string
  /** rg 的搜索目标（默认 `.`）；只搜单个文件时传文件名。 */
  target?: string
}

export interface SearchTextResult {
  matches: string[]
  totalMatches: number
  fileCount: number
  limited: boolean
}

export interface RgSearchArgsInput extends SearchTextOptions {
  query: string
}

/** rg 回执里的相对路径补上展示前缀：统一正斜杠，且不产生 `//` 或开头的 `./`。 */
export function joinSearchDisplayPath(prefix: string | undefined, relativePath: string): string {
  const normalizedRelative = relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
  const normalizedPrefix = (prefix ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normalizedPrefix) return normalizedRelative
  if (!normalizedRelative) return normalizedPrefix
  return `${normalizedPrefix}/${normalizedRelative}`
}

export function buildRgSearchArgs(options: RgSearchArgsInput): string[] {
  return [
    '--line-number',
    '--column',
    '--no-heading',
    // 只给一个文件作为目标时，rg 默认不输出文件名（--no-filename），
    // 回执会退化成 `行:列:文本`，解析就再也对不上「路径:行:列:」。
    '--with-filename',
    '--color',
    'never',
    ...(options.regex ? [] : ['--fixed-strings']),
    '--hidden',
    '--no-ignore',
    // 超长行（压缩产物/单行日志）截断输出，避免缓冲区和解析被拖慢。
    '--max-columns',
    '400',
    '--max-columns-preview',
    ...(options.caseSensitive ? ['--case-sensitive'] : ['--ignore-case']),
    '--max-count',
    '200',
    ...rgExcludeGlobs(options.exclusions),
    ...(options.includeGlobs ?? []).flatMap((glob) => ['--glob', glob]),
    ...(options.filesOnly ? ['--files-with-matches'] : []),
    '--',
    options.query,
    options.target ?? '.',
  ]
}

function runRg(projectPath: string, args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(resolveSystemToolCommand('ripgrep'), args, { cwd: projectPath, timeout: RG_TIMEOUT_MS, maxBuffer: RG_MAX_BUFFER, windowsHide: true }, (error, stdout, stderr) => {
      if (!error) {
        resolve(stdout)
        return
      }
      const code = (error as { code?: string | number }).code
      if (code === 1) {
        resolve('')
        return
      }
      if (code === 'ENOENT') {
        reject(new AgentToolError('FILE_ERROR', 'ripgrep (rg) is not installed or not on PATH'))
        return
      }
      // 个别文件无权限/无效时 rg 仍可能以退出码 2 结束但已输出命中：优先返回部分结果。
      if (stdout.trim()) {
        resolve(stdout)
        return
      }
      const stderrText = stderr.trim()
      if (/regex parse error|error: unknown escape|repetition operator missing/i.test(stderrText)) {
        reject(new AgentToolError('INVALID_REGEX', stderrText.split(/\r?\n/).slice(0, 4).join(' ').slice(0, 400)))
        return
      }
      reject(new AgentToolError('FILE_ERROR', stderrText || error.message))
    })
  })
}

export async function searchProjectText(projectPath: string, query: string, options: SearchTextOptions): Promise<SearchTextResult> {
  const root = await resolveRoot(projectPath)
  return await searchInRoot(root, query, options)
}

/** 目录搜索：命中路径默认相对该目录，补 displayPrefix 后才是可直接使用的路径。 */
export async function searchAbsoluteText(absoluteDir: string, query: string, options: SearchTextOptions): Promise<SearchTextResult> {
  let root: string
  try {
    root = await fs.realpath(absoluteDir)
  } catch {
    throw new AgentToolError('FILE_NOT_FOUND', `${absoluteDir} does not exist`)
  }
  const stat = await fs.stat(root)
  if (!stat.isDirectory()) throw new AgentToolError('FILE_ERROR', `${absoluteDir} is not a directory`)
  return await searchInRoot(root, query, options)
}

/**
 * 单文件搜索：rg 的 cwd 落在父目录、目标改成该文件名，命中路径因此仍是「文件名」，
 * 调用方通过 displayPrefix（父目录的展示路径）把它还原成完整路径。
 */
export async function searchFileText(absoluteFile: string, query: string, options: SearchTextOptions): Promise<SearchTextResult> {
  let file: string
  try {
    file = await fs.realpath(absoluteFile)
  } catch {
    throw new AgentToolError('FILE_NOT_FOUND', `${absoluteFile} does not exist`)
  }
  const stat = await fs.stat(file)
  if (!stat.isFile()) throw new AgentToolError('FILE_ERROR', `${absoluteFile} is not a regular file`)
  return await searchInRoot(path.dirname(file), query, { ...options, target: path.basename(file) })
}

async function searchInRoot(root: string, query: string, options: SearchTextOptions): Promise<SearchTextResult> {
  const args = buildRgSearchArgs({ ...options, query })
  const stdout = await runRg(root, args)
  const matches: string[] = []
  const files = new Set<string>()
  let totalMatches = 0
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue
    if (options.filesOnly) {
      // -l 输出为纯文件路径列表。
      files.add(joinSearchDisplayPath(options.displayPrefix, line))
      continue
    }
    const match = /^(.*?):(\d+):(\d+):(.*)$/.exec(line)
    if (!match) continue
    totalMatches += 1
    const relative = joinSearchDisplayPath(options.displayPrefix, match[1])
    files.add(relative)
    if (matches.length < MAX_SEARCH_MATCHES) matches.push(`${relative}:${match[2]}:${match[3]}: ${match[4].trim().slice(0, 220)}`)
  }
  if (options.filesOnly) {
    const list = [...files]
    const capped = list.slice(0, 200)
    return { matches: capped, totalMatches: list.length, fileCount: list.length, limited: list.length > capped.length }
  }
  return {
    matches,
    totalMatches,
    fileCount: files.size,
    limited: matches.length >= MAX_SEARCH_MATCHES || totalMatches > matches.length,
  }
}
