import { composeProjectTranscriptMarkdown, nextAvailableFileName, transcriptFileName, transcriptSlugFromTitle, transcriptTimestampSegment } from '../../domain/transcript/transcript.compose'
import type { EnvironmentAdapter } from '../../infrastructure/environment/environment'
import { isWithinRoot } from '../../shared/pathContainment'
import { normalizeProjectFileLinks, parseProjectTranscriptFile, projectFileSessionId, projectTranscriptsDirPath, transcriptSlugFromFileName } from '../../shared/transcript/transcript.projectFiles'
import { CLI_ERROR_CODES } from '../../shared/yworkbenchContract'
import { UseCaseError } from '../useCaseError'

/**
 * 转录导入用例（docs/todo/22 §9）：路径确认 → 原子写 → 回读自校验。
 * v1 CLI 完全不读 userData；`--project` 路径即权威。
 */

export type TranscriptConflictPolicy = 'error' | 'new' | 'replace'

export interface ImportTranscriptInput {
  environment: EnvironmentAdapter
  /** 已 realpath 的项目根（resolveProjectRoot 产出）。 */
  projectRoot: string
  title: string
  sourceLabel?: string
  body: string
  onConflict?: TranscriptConflictPolicy
  /** 覆盖写入文件名（默认按 slug + 时间戳生成），供 GUI 复用。 */
  fileName?: string
}

export interface ImportTranscriptResult {
  filePath: string
  slug: string
  sessionId: string
  replacedBackup: string | null
}

const INLINE_LINK_PATTERN = /(?<!!)\[([^\]\n]*)\]\(\s*([^)\s]+)(?:\s+[^)]*)?\)/g
const URL_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, '/')
}

/** 写前把指向项目内真实文件的链接归一为 `path[:line]` 纯文本（与 GUI 扫描口径一致）。 */
async function normalizeLinksForEnvironment(markdown: string, environment: EnvironmentAdapter, projectRoot: string): Promise<string> {
  const root = toPosix(projectRoot)
  const targets = new Set<string>()
  for (const match of markdown.matchAll(INLINE_LINK_PATTERN)) {
    const rawTarget = match[2] ?? ''
    const withoutFragment = decodeURIComponentSafe(rawTarget.split('#')[0])
    if (withoutFragment) targets.add(withoutFragment)
  }
  const resolved = new Map<string, string | null>()
  for (const target of targets) {
    const abs = /^[A-Za-z]:\//.test(target) || target.startsWith('/') ? toPosix(target) : `${root}/${toPosix(target)}`.replace(/\/+/g, '/')
    if (!isWithinRoot(root, abs)) {
      resolved.set(target, null)
      continue
    }
    const exists = await environment.fs.exists(abs).catch(() => false)
    resolved.set(target, exists ? abs.slice(root.length + 1) : null)
  }
  return normalizeProjectFileLinks(markdown, (targetPath) => resolved.get(targetPath) ?? null)
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export async function importTranscript(input: ImportTranscriptInput): Promise<ImportTranscriptResult> {
  const { environment } = input
  const onConflict: TranscriptConflictPolicy = input.onConflict ?? 'error'
  const root = toPosix(input.projectRoot)

  if (!(await environment.fs.exists(`${root}/.yworkbench`))) {
    throw new UseCaseError(CLI_ERROR_CODES.stateRejected, 1, `${root}/.yworkbench does not exist`, '先在 Workbench 中打开该项目，让它完成项目结构初始化')
  }
  const dir = projectTranscriptsDirPath(root)
  await environment.fs.mkdir(dir)

  const body = await normalizeLinksForEnvironment(input.body, environment, root)
  const composed = composeProjectTranscriptMarkdown({ title: input.title, sourceLabel: input.sourceLabel, body })

  const slug = transcriptSlugFromTitle(input.title)
  const baseName = input.fileName ?? transcriptFileName(slug, new Date())
  if (!transcriptSlugFromFileName(baseName)) {
    throw new UseCaseError(CLI_ERROR_CODES.usageError, 2, `invalid transcript file name: ${baseName}`)
  }

  let targetName = baseName
  let replacedBackup: string | null = null
  const targetPath = `${dir}/${targetName}`
  if (await environment.fs.exists(targetPath)) {
    if (onConflict === 'error') {
      throw new UseCaseError(CLI_ERROR_CODES.conflictExists, 1, `transcript file already exists: ${targetName}`, '用 --on-conflict new 追加序号，或 --on-conflict replace 备份后覆盖')
    }
    if (onConflict === 'new') {
      targetName = await nextAvailableFileName(baseName, (name) => environment.fs.exists(`${dir}/${name}`))
    } else {
      replacedBackup = `${baseName}.backup-${transcriptTimestampSegment(new Date())}.md`
      await environment.fs.rename(`${dir}/${baseName}`, `${dir}/${replacedBackup}`)
    }
  }
  const finalPath = `${dir}/${targetName}`
  if (!isWithinRoot(root, finalPath)) {
    throw new UseCaseError(CLI_ERROR_CODES.pathOutsideRoot, 2, `import target escapes the project: ${finalPath}`)
  }

  // 原子写：同目录临时名 + rename。
  const stagingPath = `${finalPath}.yworkbench-staging`
  await environment.fs.writeFile(stagingPath, composed)
  await environment.fs.rename(stagingPath, finalPath)

  const roundTrip = parseProjectTranscriptFile(await environment.fs.readFile(finalPath))
  if (!roundTrip.markdown.trim()) {
    throw new UseCaseError(CLI_ERROR_CODES.internalError, 3, `written transcript failed read-back validation: ${finalPath}`)
  }

  return { filePath: finalPath, slug: transcriptSlugFromFileName(targetName) ?? slug, sessionId: projectFileSessionId(transcriptSlugFromFileName(targetName) ?? slug), replacedBackup }
}
