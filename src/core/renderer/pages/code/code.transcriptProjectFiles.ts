import { buildLineAnchor, buildRefKey } from '../../../shared/codeSnapshot/objectKey'
import { RUN_TASK_CONFIG_DIR_NAME } from '../../../shared/runTasks'
import { projectFileSessionId, slugFromProjectFileSessionId, transcriptSlugFromFileName } from '../../../shared/transcript/transcript.projectFiles'
import type { TranscriptReference, TranscriptSession } from '../../../shared/types'

/** `.yworkbench/transcripts` 的项目相对目录（POSIX 风格）。 */
export const PROJECT_TRANSCRIPTS_RELATIVE_DIR = `${RUN_TASK_CONFIG_DIR_NAME}/transcripts`

const SPEC_SCHEME = 'transcript-ref://'
const INLINE_REF_SCHEME = 'transcript-ref://inline/'

function normalizeRelativePath(value: string): string {
  return value.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

export function isProjectTranscriptsDirectory(relativePath: string): boolean {
  return normalizeRelativePath(relativePath).replace(/\/+$/, '') === PROJECT_TRANSCRIPTS_RELATIVE_DIR
}

/** 仅命中直接子文件 `.yworkbench/transcripts/<slug>.md`，并复用 slug 规则排除 README / 临时文件。 */
export function transcriptSlugFromProjectRelativePath(relativePath: string): string | null {
  const normalized = normalizeRelativePath(relativePath)
  const prefix = `${PROJECT_TRANSCRIPTS_RELATIVE_DIR}/`
  if (!normalized.startsWith(prefix)) return null
  const rest = normalized.slice(prefix.length)
  if (!rest || rest.includes('/')) return null
  return transcriptSlugFromFileName(rest)
}

export function projectTranscriptFilePath(slug: string): string {
  return `${PROJECT_TRANSCRIPTS_RELATIVE_DIR}/${slug}.md`
}

export function projectTranscriptSessionIdForPath(relativePath: string): string | null {
  const slug = transcriptSlugFromProjectRelativePath(relativePath)
  return slug ? projectFileSessionId(slug) : null
}

/** summary 列表 → `.yworkbench/transcripts/<slug>.md` 到转录标题的映射（仅 ts-file-* 会话）。 */
export function buildTranscriptTitleByPath(summaries: ReadonlyArray<{ id: string; title: string }>): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  for (const summary of summaries) {
    const slug = slugFromProjectFileSessionId(summary.id)
    if (!slug) continue
    const title = summary.title?.trim() || slug
    map.set(projectTranscriptFilePath(slug), title)
  }
  return map
}

export type TranscriptReferenceClickTarget = {
  transcriptId: string
  referenceId: string
  transcriptTitle: string
  /** 被引用文件的相对路径：工作区快照面板标题/图标用。 */
  relativePath: string
  view: 'reference'
}

function buildInlineRefScheme(relativePath: string, line: number | null): string {
  return `${INLINE_REF_SCHEME}${encodeURIComponent(normalizeRelativePath(relativePath))}/${line && line > 0 ? line : 0}`
}

/**
 * 把转录 md 内的代码引用点击解析为抽屉目标：
 * 1) 整行 / 已有引用（href 命中 session.references）；
 * 2) 句中内联 `transcript-ref://inline/<path>/<line>` 先按路径+行号匹配会话引用，命中不到再以 inline 载荷合成。
 */
export function resolveTranscriptReferenceClickTarget(input: { href: string; session: TranscriptSession | null; transcriptId: string; transcriptTitle: string }): TranscriptReferenceClickTarget | null {
  const href = input.href.trim()
  if (!href) return null
  const transcriptTitle = input.transcriptTitle || input.transcriptId
  const references = input.session?.references ?? []
  const direct = references.find((item) => item.href === href || `${SPEC_SCHEME}${item.id}` === href) ?? (href.startsWith(SPEC_SCHEME) ? references.find((item) => item.id === href.slice(SPEC_SCHEME.length)) : undefined)
  if (direct) {
    return { transcriptId: input.transcriptId, referenceId: direct.id, transcriptTitle, relativePath: normalizeRelativePath(direct.relativePath), view: 'reference' }
  }
  if (!href.startsWith(INLINE_REF_SCHEME)) return null
  const suffix = href.slice(SPEC_SCHEME.length)
  const parsed = parseInlineRefHref(href)
  if (!parsed) return null
  const matched = references.find((item) => normalizeRelativePath(item.relativePath) === parsed.relativePath && (item.lineNumber ?? 1) === (parsed.line ?? 1))
  return {
    transcriptId: input.transcriptId,
    referenceId: matched?.id ?? suffix,
    transcriptTitle,
    relativePath: normalizeRelativePath(matched?.relativePath ?? parsed.relativePath),
    view: 'reference',
  }
}

export function resolveTranscriptProjectLinkTarget(input: { relativePath: string; line?: number | null; session: TranscriptSession | null; transcriptId: string; transcriptTitle: string }): TranscriptReferenceClickTarget | null {
  const href = buildInlineRefScheme(input.relativePath, input.line ?? null)
  return resolveTranscriptReferenceClickTarget({
    href,
    session: input.session,
    transcriptId: input.transcriptId,
    transcriptTitle: input.transcriptTitle,
  })
}

function parseInlineRefHref(href: string): { relativePath: string; line: number | null } | null {
  if (!href.startsWith(INLINE_REF_SCHEME)) return null
  const body = href.slice(INLINE_REF_SCHEME.length)
  const splitIndex = body.lastIndexOf('/')
  if (splitIndex <= 0) return null
  let relativePath = body.slice(0, splitIndex)
  try {
    relativePath = decodeURIComponent(relativePath)
  } catch {
    // 保留原文
  }
  relativePath = normalizeRelativePath(relativePath)
  if (!relativePath) return null
  const lineValue = Number(body.slice(splitIndex + 1))
  return { relativePath, line: Number.isFinite(lineValue) && lineValue > 0 ? lineValue : null }
}

/** TranscriptContentDrawer 引用视图：从会话里按 id / href 找引用，内联引用按 buildRefKey 规则合成。 */
export function resolveTranscriptDrawerReference(session: TranscriptSession, referenceId: string): TranscriptReference | null {
  const direct = session.references.find((item) => item.id === referenceId || item.href === referenceId || item.href === `${SPEC_SCHEME}${referenceId}`)
  if (direct) return direct
  const href = referenceId.startsWith(SPEC_SCHEME) ? referenceId : `${SPEC_SCHEME}${referenceId}`
  const inline = parseInlineRefHref(href)
  if (!inline) return null
  const matched = session.references.find((item) => normalizeRelativePath(item.relativePath) === inline.relativePath && (item.lineNumber ?? 1) === (inline.line ?? 1))
  if (matched) return matched
  const lineNumber = inline.line ?? 1
  return {
    id: referenceId,
    sessionId: session.id,
    relativePath: inline.relativePath,
    lineNumber,
    label: `${inline.relativePath}:${lineNumber}`,
    rawText: inline.relativePath,
    href,
    refKey: buildRefKey({
      sessionId: session.id,
      relativePath: inline.relativePath,
      lineAnchor: buildLineAnchor(lineNumber),
      occurrence: 0,
    }),
    messageRange: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
  }
}
