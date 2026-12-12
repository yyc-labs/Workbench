import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isHtmlFilePath } from '../../../shared/browserAgent/urlPolicy'

export class BrowserPathError extends Error {
  constructor(
    public readonly code: 'INVALID_ARGS' | 'URL_BLOCKED' | 'TARGET_NOT_FOUND',
    message: string,
  ) {
    super(message)
  }
}

/** upload 文件的硬上限：单文件 64MB、单步最多 5 个。 */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024
export const MAX_UPLOAD_FILE_COUNT = 5

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathInsideProject(projectRootReal: string, candidateReal: string): boolean {
  const root = normalizeForCompare(projectRootReal)
  const candidate = normalizeForCompare(candidateReal)
  if (candidate === root) return true
  return candidate.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`)
}

/** 项目内 HTML 文件 → file:// URL；越界、非 HTML、不存在的文件都会被拒绝。 */
export async function resolveProjectHtmlTarget(projectRoot: string, relativePath: string, hash?: string): Promise<{ absolutePath: string; fileUrl: string }> {
  const raw = relativePath.trim().replace(/\\/g, '/')
  if (!raw) throw new BrowserPathError('INVALID_ARGS', 'path is required')
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) throw new BrowserPathError('INVALID_ARGS', 'path must be project-relative')
  if (raw.split('/').some((segment) => segment === '..')) throw new BrowserPathError('INVALID_ARGS', 'path must not contain ".."')
  if (!isHtmlFilePath(raw)) throw new BrowserPathError('INVALID_ARGS', 'browser_open_file supports .html and .htm files only')

  const absolutePath = path.resolve(projectRoot, raw)
  let rootReal: string
  let fileReal: string
  try {
    rootReal = await fs.realpath(projectRoot)
  } catch {
    rootReal = path.resolve(projectRoot)
  }
  try {
    fileReal = await fs.realpath(absolutePath)
  } catch {
    throw new BrowserPathError('TARGET_NOT_FOUND', `File not found: ${raw}`)
  }
  if (!isPathInsideProject(rootReal, fileReal)) throw new BrowserPathError('URL_BLOCKED', `${raw} is outside the project directory`)
  const stat = await fs.stat(fileReal)
  if (!stat.isFile()) throw new BrowserPathError('INVALID_ARGS', `${raw} is not a regular file`)
  const fileUrl = pathToFileURL(fileReal)
  if (hash) fileUrl.hash = hash.replace(/^#/, '')
  return { absolutePath: fileReal, fileUrl: fileUrl.toString() }
}

/**
 * upload 文件路径解析：项目内相对路径按项目根解析且不得越界；绝对路径按用户显式给出的本机路径读取。
 * 不管哪种，都要求存在、是普通文件、不超过单文件上限——上传前先把错误说清楚，不要交给 Playwright 报晦涩错误。
 */
export async function resolveUploadTargets(projectRoot: string, files: readonly string[]): Promise<string[]> {
  if (files.length === 0) throw new BrowserPathError('INVALID_ARGS', 'files is required')
  if (files.length > MAX_UPLOAD_FILE_COUNT) throw new BrowserPathError('INVALID_ARGS', `at most ${MAX_UPLOAD_FILE_COUNT} files can be uploaded per step`)
  let rootReal: string
  try {
    rootReal = await fs.realpath(projectRoot)
  } catch {
    rootReal = path.resolve(projectRoot)
  }

  const resolved: string[] = []
  for (const raw of files) {
    const input = raw.trim()
    if (!input) throw new BrowserPathError('INVALID_ARGS', 'files must not contain empty paths')
    const isAbsolute = path.isAbsolute(input) || /^[a-zA-Z]:[\\/]/.test(input)
    const candidate = isAbsolute ? path.resolve(input) : path.resolve(projectRoot, input)
    if (!isAbsolute && input.split(/[\\/]/).some((segment) => segment === '..')) {
      throw new BrowserPathError('INVALID_ARGS', `${input} must be project-relative without ".."`)
    }
    let real: string
    try {
      real = await fs.realpath(candidate)
    } catch {
      throw new BrowserPathError('TARGET_NOT_FOUND', `File not found: ${input}`)
    }
    if (!isAbsolute && !isPathInsideProject(rootReal, real)) throw new BrowserPathError('URL_BLOCKED', `${input} is outside the project directory; pass an absolute path instead`)
    const stat = await fs.stat(real)
    if (!stat.isFile()) throw new BrowserPathError('INVALID_ARGS', `${input} is not a regular file`)
    if (stat.size > MAX_UPLOAD_BYTES) throw new BrowserPathError('INVALID_ARGS', `${input} is larger than ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))}MB`)
    resolved.push(real)
  }
  return resolved
}

/** 仅允许停留/跳转到项目内的 file:// 页面；其他协议由调用方另行判定。 */
export async function isFilePageInsideProject(pageUrl: string, projectRoot: string): Promise<boolean> {
  if (!pageUrl.startsWith('file:')) return true
  try {
    const parsed = new URL(pageUrl)
    const decodedPath = decodeURIComponent(parsed.pathname)
    // UNC（WSL 项目）在 file URL 里是主机名 + 路径，Windows 侧要还原成 \\host\share 形式。
    const filePath = process.platform === 'win32' && parsed.hostname ? `\\\\${parsed.hostname}${decodedPath.replace(/\//g, '\\')}` : process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decodedPath) ? decodedPath.slice(1) : decodedPath
    const candidateReal = await fs.realpath(filePath)
    const rootReal = await fs.realpath(projectRoot)
    return isPathInsideProject(rootReal, candidateReal)
  } catch {
    return false
  }
}
