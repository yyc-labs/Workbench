import { execFile } from 'node:child_process'
import type { Dirent, Stats } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { inferCodeLanguage } from '../../../shared/codeLanguage'
import type { ProjectFileContentSearchResult, ProjectFileNode, ProjectFilePreviewKind } from '../../../shared/types'

export interface ProjectFileExclusions {
  /** 全局忽略目录名（任意深度按名字匹配）。 */
  directories: ReadonlySet<string>
  /** 全局忽略文件名（任意深度按名字匹配）。 */
  files: ReadonlySet<string>
  /** 项目级排除目录：相对路径，命中该路径及其子树。 */
  projectExcludedDirectories: ReadonlySet<string>
  /** 项目级不排除目录（override）：相对路径，命中该路径及其子树。 */
  projectIncludedDirectories: ReadonlySet<string>
}

export const MAX_TEXT_FILE_SIZE = 1024 * 1024
export const MAX_TREE_FILES = 5000
export const MAX_TREE_DEPTH = 8
export const MAX_DIRECTORY_ENTRIES = 10_000
export const LARGE_PROJECT_AUTOLOAD_FILE_LIMIT = 4000
export const MAX_BINARY_PROBE_BYTES = 8 * 1024
export const RG_FILE_LIST_TIMEOUT_MS = 20_000
export const RG_FILE_LIST_MAX_BUFFER = 16 * 1024 * 1024
export const MAX_SEARCH_RESULTS = 500
export const PROJECT_FILE_LIST_CACHE_TTL_MS = 15_000
export const MAX_CONTENT_SEARCH_FILES = 200
export const MAX_CONTENT_SEARCH_TOTAL_MATCHES = 2000
export const MAX_CONTENT_SEARCH_MATCHES_PER_FILE = 40
export const RG_CONTENT_SEARCH_TIMEOUT_MS = 25_000
export const RG_CONTENT_SEARCH_MAX_BUFFER = 32 * 1024 * 1024
export const RG_CONTENT_SEARCH_MAX_COLUMNS = 500

export const EXCLUDED_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.turbo', '.cache', 'coverage', '.venv', 'venv', '__pycache__'])

export const EXCLUDED_FILES = new Set(['.DS_Store', 'Thumbs.db'])

/** 无项目配置时的排除基线：全局默认清单 + 空的项目级清单。 */
export const DEFAULT_PROJECT_FILE_EXCLUSIONS: ProjectFileExclusions = {
  directories: EXCLUDED_DIRECTORIES,
  files: EXCLUDED_FILES,
  projectExcludedDirectories: new Set(),
  projectIncludedDirectories: new Set(),
}

export function createRgExcludeGlobs(exclusions: ProjectFileExclusions): string[] {
  const globs = new Set<string>()
  // 项目 include 是「保留」语义，rg glob 只有排除语义表达不了：当某个全局忽略名出现在
  // 项目 include 路径的任一段里，对应的 !name/** 必须放弃（否则 rg 直接不返回这些文件，
  // 后续 filterListedFilePaths 无从找回），由逐前缀后过滤兜住精度。
  const protectedNames = new Set<string>()
  for (const included of exclusions.projectIncludedDirectories) {
    for (const segment of included.split('/')) protectedNames.add(segment)
  }
  for (const directory of exclusions.directories) {
    if (protectedNames.has(directory)) continue
    globs.add(`!${directory}/**`)
    globs.add(`!**/${directory}/**`)
  }
  for (const file of exclusions.files) {
    globs.add(`!${file}`)
    globs.add(`!**/${file}`)
  }
  // 项目排除按精确相对路径生成 glob；其下存在项目 include（更具体）时同样放弃粗排除。
  for (const directoryPath of exclusions.projectExcludedDirectories) {
    let hasIncludedDescendant = false
    for (const included of exclusions.projectIncludedDirectories) {
      if (included.startsWith(`${directoryPath}/`)) {
        hasIncludedDescendant = true
        break
      }
    }
    if (hasIncludedDescendant) continue
    globs.add(`!${directoryPath}/**`)
  }
  return Array.from(globs)
}

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.tiff',
  '.mp3',
  '.wav',
  '.flac',
  '.aac',
  '.ogg',
  '.m4a',
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.webm',
  '.pdf',
  '.doc',
  '.docx',
  '.zip',
  '.gz',
  '.tar',
  '.tgz',
  '.7z',
  '.rar',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.jar',
  '.class',
  '.wasm',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.bin',
  '.dat',
  '.db',
  '.sqlite',
  '.sqlite3',
  '.lockb',
])

export const PREVIEW_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.tiff', '.tif', '.avif'])
export const PREVIEW_HTML_EXTENSIONS = new Set(['.html', '.htm'])
export const PREVIEW_PDF_EXTENSIONS = new Set(['.pdf'])
export const PREVIEW_DOCX_EXTENSIONS = new Set(['.docx'])
/** docx 预览（快速预览 docx-preview / 精准渲染 LibreOffice→PDF）已实施。 */
const DOCX_PREVIEW_ENABLED = true
export const PREVIEW_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm'])
export const PREVIEW_AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a'])
export const PREVIEW_CSV_EXTENSIONS = new Set(['.csv', '.tsv'])
export const PREVIEW_MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdx', '.mdc'])
/** YScene 场景入口：内容仍是 JSON 文本，由 renderer 的场景引擎解析成可视化场景。 */
export const PREVIEW_YSCENE_EXTENSIONS = new Set(['.yscene'])

export function inferPreviewKindFromPath(relativePath: string): ProjectFilePreviewKind {
  const ext = path.extname(relativePath).toLowerCase()
  if (PREVIEW_YSCENE_EXTENSIONS.has(ext)) return 'yscene'
  if (PREVIEW_IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (PREVIEW_HTML_EXTENSIONS.has(ext)) return 'html'
  if (PREVIEW_PDF_EXTENSIONS.has(ext)) return 'pdf'
  // .docx 优先于二进制判定（OOXML zip 包，由 docx-preview 渲染）；旧版 .doc 落入 unsupported。
  if (DOCX_PREVIEW_ENABLED && PREVIEW_DOCX_EXTENSIONS.has(ext)) return 'docx'
  if (PREVIEW_VIDEO_EXTENSIONS.has(ext)) return 'video'
  if (PREVIEW_AUDIO_EXTENSIONS.has(ext)) return 'audio'
  if (PREVIEW_CSV_EXTENSIONS.has(ext)) return 'csv'
  if (PREVIEW_MARKDOWN_EXTENSIONS.has(ext)) return 'markdown'
  if (BINARY_EXTENSIONS.has(ext)) return 'unsupported'
  return 'text'
}

export function mimeTypeFromPreviewPath(relativePath: string): string {
  const lower = relativePath.toLowerCase()
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html'
  if (lower.endsWith('.css')) return 'text/css'
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'text/javascript'
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) return 'application/json'
  if (lower.endsWith('.xml')) return 'application/xml'
  if (lower.endsWith('.woff2')) return 'font/woff2'
  if (lower.endsWith('.woff')) return 'font/woff'
  if (lower.endsWith('.ttf')) return 'font/ttf'
  if (lower.endsWith('.otf')) return 'font/otf'
  if (lower.endsWith('.eot')) return 'application/vnd.ms-fontobject'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.ico')) return 'image/x-icon'
  if (lower.endsWith('.tif') || lower.endsWith('.tiff')) return 'image/tiff'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.mp4')) return 'video/mp4'
  if (lower.endsWith('.webm')) return 'video/webm'
  if (lower.endsWith('.mov')) return 'video/quicktime'
  if (lower.endsWith('.mkv')) return 'video/x-matroska'
  if (lower.endsWith('.avi')) return 'video/x-msvideo'
  if (lower.endsWith('.mp3')) return 'audio/mpeg'
  if (lower.endsWith('.wav')) return 'audio/wav'
  if (lower.endsWith('.flac')) return 'audio/flac'
  if (lower.endsWith('.aac')) return 'audio/aac'
  if (lower.endsWith('.ogg')) return 'audio/ogg'
  if (lower.endsWith('.m4a')) return 'audio/mp4'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  return 'application/octet-stream'
}

export class ProjectFileServiceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectFileServiceError'
  }
}

export interface ScanCounters {
  filesScanned: number
  skippedFiles: number
  skippedDirectories: number
}

export interface FilterListedPathsResult {
  acceptedPaths: string[]
  skippedFiles: number
}

export interface DirectoryListCounters {
  skippedFiles: number
  skippedDirectories: number
}

export interface AutoLoadProbeCounters {
  filesSeen: number
}

export interface RgOutputData {
  text?: string
  bytes?: string
}

export interface RgOutputSubmatch {
  start?: number
  end?: number
}

export interface RgJsonMatchMessage {
  type?: string
  data?: {
    path?: RgOutputData
    lines?: RgOutputData
    line_number?: number
    submatches?: RgOutputSubmatch[]
  }
}

export interface OpenValidatedFileHandleResult {
  fileHandle: fs.FileHandle
  stat: Stats
  rootRealPath: string
  targetRealPath: string
  normalizedRelativePath: string
}

export function toPosixRelativePath(value: string): string {
  return value.replace(/\\/g, '/')
}

export function normalizeRelativeInput(relativePath: string): string {
  const trimmed = relativePath.trim()
  if (!trimmed) {
    throw new ProjectFileServiceError('Relative file path is required.')
  }
  const normalized = path.posix.normalize(trimmed.replace(/\\/g, '/'))
  if (normalized === '.' || normalized === '') {
    throw new ProjectFileServiceError('Relative file path is required.')
  }
  if (normalized.startsWith('../') || normalized === '..') {
    throw new ProjectFileServiceError('Path traversal is not allowed.')
  }
  if (path.posix.isAbsolute(normalized)) {
    throw new ProjectFileServiceError('Absolute paths are not allowed.')
  }
  return normalized
}

export function validateRelativePathLooksSafe(relativePath: string): void {
  if (/^[A-Za-z]:[\\/]/.test(relativePath)) {
    throw new ProjectFileServiceError('Windows absolute paths are not allowed.')
  }

  if (path.isAbsolute(relativePath)) {
    throw new ProjectFileServiceError('Absolute paths are not allowed.')
  }
}

export function compareTreeNodesByName(a: ProjectFileNode, b: ProjectFileNode): number {
  if (a.kind !== b.kind) {
    return a.kind === 'directory' ? -1 : 1
  }
  return a.name.localeCompare(b.name)
}

export function ensureWithinRoot(rootRealPath: string, targetRealPath: string): void {
  if (targetRealPath === rootRealPath) return
  if (targetRealPath.startsWith(`${rootRealPath}${path.sep}`)) return
  throw new ProjectFileServiceError('Target path is outside project root.')
}

export function normalizeImageExtension(extension: string): string {
  const normalized = extension.trim().toLowerCase().replace(/^\./, '')
  if (!normalized) return 'png'
  if (!/^[a-z0-9]+$/.test(normalized)) return 'png'
  const aliasMap: Record<string, string> = {
    jpeg: 'jpg',
    tif: 'tiff',
  }
  return aliasMap[normalized] ?? normalized
}

export async function resolveRoot(projectPath: string): Promise<string> {
  const rootRealPath = await fs.realpath(projectPath)
  const rootStat = await fs.stat(rootRealPath)
  if (!rootStat.isDirectory()) {
    throw new ProjectFileServiceError('Project path is not a directory.')
  }
  return rootRealPath
}

export async function openValidatedFileHandle(projectPath: string, relativePath: string): Promise<OpenValidatedFileHandleResult> {
  const rootRealPath = await resolveRoot(projectPath)
  const normalizedRelativePath = normalizeRelativeInput(relativePath)
  validateRelativePathLooksSafe(normalizedRelativePath)
  const targetCandidatePath = path.resolve(rootRealPath, normalizedRelativePath)
  const targetRealPath = await fs.realpath(targetCandidatePath)
  ensureWithinRoot(rootRealPath, targetRealPath)
  const fileHandle = await fs.open(targetRealPath, 'r')

  try {
    const stat = await fileHandle.stat()
    if (!stat.isFile()) {
      throw new ProjectFileServiceError('Selected path is not a regular file.')
    }
    return {
      fileHandle,
      stat,
      rootRealPath,
      targetRealPath,
      normalizedRelativePath: toPosixRelativePath(normalizedRelativePath),
    }
  } catch (error) {
    await fileHandle.close().catch(() => undefined)
    throw error
  }
}

export function inferLanguageFromPath(relativePath: string): string {
  return inferCodeLanguage(relativePath)
}

export type DirectoryExclusionSource = 'global' | 'project'

export type DirectoryExclusionResolution = { excluded: false; projectIncluded?: boolean } | { excluded: true; source: DirectoryExclusionSource }

/**
 * 项目级目录规则匹配：对该路径自身及全部祖先逐级取「最长命中」。
 * 更具体的路径优先（include build + exclude build/cache 时，build/cache 仍被排除）；
 * 同一路径同时出现在两张清单时 include 胜出（正常操作会互斥维护，这里只兜底手改配置）。
 */
function matchProjectDirectoryRule(relativePath: string, exclusions: ProjectFileExclusions): 'include' | 'exclude' | null {
  if (exclusions.projectIncludedDirectories.size === 0 && exclusions.projectExcludedDirectories.size === 0) return null
  const segments = relativePath.split('/')
  for (let depth = segments.length; depth >= 1; depth -= 1) {
    const prefix = segments.slice(0, depth).join('/')
    if (exclusions.projectIncludedDirectories.has(prefix)) return 'include'
    if (exclusions.projectExcludedDirectories.has(prefix)) return 'exclude'
  }
  return null
}

/**
 * 目录排除判定的唯一入口（枚举目录 / rg 列表后过滤 / 自动加载探测共用）：
 * 项目 include（更具体或同级）→ 不排除；项目 exclude → 排除；否则按全局名字排除。
 * projectIncluded 仅在「该路径自身」命中 include 且全局按名字会排除它时置位：
 * 这是右键可撤销的放行 override（祖先 include 带来的可见不算，撤销入口落在祖先节点）。
 */
export function resolveDirectoryExclusion(name: string, relativePath: string, exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS): DirectoryExclusionResolution {
  const projectRule = matchProjectDirectoryRule(relativePath, exclusions)
  if (projectRule === 'include') {
    const projectIncluded = exclusions.projectIncludedDirectories.has(relativePath) && isExcludedDirectory(name, exclusions)
    return projectIncluded ? { excluded: false, projectIncluded: true } : { excluded: false }
  }
  if (projectRule === 'exclude') return { excluded: true, source: 'project' }
  if (isExcludedDirectory(name, exclusions)) return { excluded: true, source: 'global' }
  return { excluded: false }
}

export function isExcludedDirectory(name: string, exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS): boolean {
  return exclusions.directories.has(name)
}

export function isExcludedFile(name: string, exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS): boolean {
  return exclusions.files.has(name)
}

export function isLikelyBinaryByExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return BINARY_EXTENSIONS.has(ext)
}

export async function containsBinaryNullByte(fileHandle: fs.FileHandle): Promise<boolean> {
  const probe = Buffer.alloc(MAX_BINARY_PROBE_BYTES)
  const { bytesRead } = await fileHandle.read(probe, 0, MAX_BINARY_PROBE_BYTES, 0)
  for (let i = 0; i < bytesRead; i += 1) {
    if (probe[i] === 0) return true
  }
  return false
}

export function normalizeListedRelativePath(rawPath: string): string | null {
  const normalized = path.posix.normalize(rawPath.trim().replace(/\\/g, '/'))
  if (!normalized || normalized === '.' || normalized === '..') return null
  if (normalized.startsWith('../') || path.posix.isAbsolute(normalized)) return null
  return normalized
}

export function hasExcludedDirectorySegment(relativePath: string, exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS): boolean {
  const segments = relativePath.split('/')
  if (segments.length <= 1) return false
  for (let i = 1; i < segments.length; i += 1) {
    const directoryPath = segments.slice(0, i).join('/')
    if (resolveDirectoryExclusion(segments[i - 1], directoryPath, exclusions).excluded) return true
  }
  return false
}

export function shouldSkipListedFilePath(relativePath: string, exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS): boolean {
  const segments = relativePath.split('/')
  const fileName = segments[segments.length - 1]
  if (!fileName) return true
  if (isExcludedFile(fileName, exclusions)) return true
  if (hasExcludedDirectorySegment(relativePath, exclusions)) return true
  return false
}

export function fileDepth(relativePath: string): number {
  return relativePath.split('/').length - 1
}

function compactPathToken(value: string): string {
  return value.toLowerCase().replace(/[/\\._\-\s]+/g, '')
}

function isSubsequenceMatch(needle: string, haystack: string): boolean {
  if (!needle) return true
  let needleIndex = 0
  for (let i = 0; i < haystack.length; i += 1) {
    if (haystack[i] === needle[needleIndex]) {
      needleIndex += 1
      if (needleIndex >= needle.length) return true
    }
  }
  return false
}

export function fuzzyPathMatch(query: string, candidate: string): boolean {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return true

  const normalizedCandidate = candidate.toLowerCase()
  if (normalizedCandidate.includes(normalizedQuery)) return true

  const compactQuery = compactPathToken(normalizedQuery)
  const compactCandidate = compactPathToken(normalizedCandidate)
  if (!compactQuery) return true

  return isSubsequenceMatch(compactQuery, compactCandidate)
}

export function fileNameFromRelativePath(relativePath: string): string {
  const segments = relativePath.split('/')
  return segments[segments.length - 1] || relativePath
}

export function decodeRgOutputData(data: RgOutputData | undefined): string {
  if (!data) return ''
  if (typeof data.text === 'string') return data.text
  if (typeof data.bytes === 'string') {
    try {
      return Buffer.from(data.bytes, 'base64').toString('utf8')
    } catch {
      return ''
    }
  }
  return ''
}

export function normalizeSearchLineText(lineText: string): string {
  return lineText.replace(/\r?\n$/, '')
}

/**
 * ripgrep 的 submatch start/end 是**字节**偏移，而编辑器列与渲染切片都用字符口径：
 * 含中文等非 ASCII 的行直接用字节偏移会整体右移。这里转换为 UTF-16 字符索引，
 * 偏移越界（行被 --max-columns 截断等）时收敛到文本末尾。
 */
export function byteOffsetToUtf16Index(text: string, byteOffset: number): number {
  if (!Number.isFinite(byteOffset) || byteOffset <= 0) return 0
  let bytes = 0
  for (let index = 0; index < text.length; index += 1) {
    if (bytes >= byteOffset) return index
    bytes += Buffer.byteLength(text[index], 'utf8')
  }
  return text.length
}

export function normalizeContentSearchIncludeGlobs(includeGlobs: unknown): string[] {
  if (!Array.isArray(includeGlobs)) return []
  const normalized = Array.from(new Set(includeGlobs.map((item) => (typeof item === 'string' ? item.trim() : '')).filter((item) => item.length > 0)))
  return normalized.slice(0, 24)
}

export function parseSearchMatchLine(rawLine: string): RgJsonMatchMessage | null {
  const trimmed = rawLine.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as RgJsonMatchMessage
  } catch {
    return null
  }
}

export function toContentSearchResultRecord(results: Map<string, ProjectFileContentSearchResult>, relativePath: string): ProjectFileContentSearchResult {
  const existing = results.get(relativePath)
  if (existing) return existing
  const next: ProjectFileContentSearchResult = {
    relativePath,
    name: fileNameFromRelativePath(relativePath),
    matchCount: 0,
    matches: [],
  }
  results.set(relativePath, next)
  return next
}

export function filterListedFilePaths(listedPaths: string[], exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS, maxFiles: number = MAX_TREE_FILES): FilterListedPathsResult {
  let skippedFiles = 0
  const acceptedPaths: string[] = []

  for (const relativePath of listedPaths) {
    if (shouldSkipListedFilePath(relativePath, exclusions)) {
      skippedFiles += 1
      continue
    }

    if (fileDepth(relativePath) > MAX_TREE_DEPTH) {
      skippedFiles += 1
      continue
    }

    if (acceptedPaths.length >= maxFiles) {
      skippedFiles += 1
      continue
    }

    acceptedPaths.push(relativePath)
  }

  return { acceptedPaths, skippedFiles }
}

export async function scanDirectoryForAutoLoadThreshold(rootRealPath: string, absoluteDirPath: string, depth: number, limit: number, counters: AutoLoadProbeCounters, exclusions: ProjectFileExclusions = DEFAULT_PROJECT_FILE_EXCLUSIONS): Promise<void> {
  if (counters.filesSeen > limit) return
  if (depth > MAX_TREE_DEPTH) return

  let entries: Dirent[]
  try {
    entries = await fs.readdir(absoluteDirPath, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (counters.filesSeen > limit) return

    const entryAbsolutePath = path.join(absoluteDirPath, entry.name)
    const relativePath = toPosixRelativePath(path.relative(rootRealPath, entryAbsolutePath))
    if (!relativePath || relativePath.startsWith('..')) continue

    if (entry.isDirectory()) {
      if (resolveDirectoryExclusion(entry.name, relativePath, exclusions).excluded) continue
      await scanDirectoryForAutoLoadThreshold(rootRealPath, entryAbsolutePath, depth + 1, limit, counters, exclusions)
      continue
    }

    if (!entry.isFile()) continue
    if (isExcludedFile(entry.name, exclusions)) continue
    counters.filesSeen += 1
  }
}

export async function execFileUtf8(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'rg',
      args,
      {
        cwd,
        encoding: 'utf8',
        timeout: RG_FILE_LIST_TIMEOUT_MS,
        maxBuffer: RG_FILE_LIST_MAX_BUFFER,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          const next = error as NodeJS.ErrnoException & { stdout?: string }
          next.stdout = typeof stdout === 'string' ? stdout : ''
          reject(next)
          return
        }
        resolve(typeof stdout === 'string' ? stdout : '')
      },
    )
  })
}

export async function execFileUtf8WithLimits(cwd: string, args: string[], timeoutMs: number, maxBufferBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'rg',
      args,
      {
        cwd,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: maxBufferBytes,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          const next = error as NodeJS.ErrnoException & { stdout?: string }
          next.stdout = typeof stdout === 'string' ? stdout : ''
          reject(next)
          return
        }
        resolve(typeof stdout === 'string' ? stdout : '')
      },
    )
  })
}

export function toProjectFileServiceErrorMessage(error: unknown): string {
  if (error instanceof ProjectFileServiceError) {
    return error.message
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return 'Unknown project file service error.'
}
