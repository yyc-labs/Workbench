/**
 * Markdown 渲染层「代码引用」解析（纯文本工具 + 项目内存在性校验 hook）。
 *
 * 链接契约（`[显示文本](项目内文件路径)` 与行号优先级）统一在 shared/markdownFileLinkRef。
 * 转录摄取会把标准链接拍平成纯文本 `path:line` 且只把独立成行的重新链回，
 * 这里在显示层把句中的 `path[:line]` token 转成可点的内联引用（存量记录同样生效）。
 */
import { useEffect, useMemo, useState } from 'react'
import { parseFileLinkLineRef, stripPathLineSuffix } from '../../shared/markdownFileLinkRef'
import { resolveCandidateRelativePath } from './agentHistoryFileLinks'
import { fileNameFromRelativePath } from './projectPaths'

/**
 * 「代码引用」行号/路径变体的解析规则统一在 shared/markdownFileLinkRef，
 * 这里只做渲染层封装；新增书写变体请改那个文件。
 */

/** 行号优先级见 shared/markdownFileLinkRef#parseFileLinkLineRef。 */
export function parseMarkdownLinkRefLine(labelText: string, href: string): { line: number | null; column: number | null } {
  return parseFileLinkLineRef(labelText, href)
}

/** 转录内联引用的自定义协议（transcript-ref:// 前缀复用现有 a 组件内部链接样式）。 */
export const PROJECT_FILE_REF_SCHEME = 'transcript-ref://inline/'

const PROTECTED_REGION_PATTERN = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g
const MARKDOWN_LINK_SPAN_PATTERN = /!?\[[^\]\n]*\]\([^()\s]+\)/g
// 行内代码参与识别时只保护围栏块：模型习惯用反引号写路径，整段 `` `src/a.ts:12` `` 应当可点。
const FENCED_REGION_PATTERN = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g
const INLINE_CODE_SPAN_PATTERN = /`([^`\n]*)`/g
// 与 agentHistoryFileLinks 同构：Windows 盘符绝对路径优先，`https://` 会被首alternation
// 连 `s:` 一起吞掉从而命中 `://` 排除，避免把 URL 域名误判成相对路径。
const FILE_PATH_TOKEN_PATTERN = /(?:[A-Za-z]:[\\/][\w.\-\\/]+|[\w.-]+(?:[\\/][\w.-]+)+)(?::(\d{1,7}))?(?::(\d{1,7}))?/g
const TRAILING_NOISE_PATTERN = /[.,;:!?*'"]+$/

export type MarkdownFileRefTarget = {
  relativePath: string
  line: number | null
  column: number | null
}

export type InlineFileLinkOptions = {
  /** 行内代码里的「整段就是一个路径」也参与识别（AI 对话正文常用反引号写路径）。 */
  includeInlineCode?: boolean
}

function cleanToken(raw: string): string {
  return raw.trim().replace(TRAILING_NOISE_PATTERN, '')
}

function looksLikeFilePath(token: string): boolean {
  if (!token || token.includes('://')) return false
  const segments = token.split(/[\\/]/).filter(Boolean)
  if (segments.length === 0) return false
  return /\.[A-Za-z0-9]{1,8}$/.test(segments[segments.length - 1])
}

function tryDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** file:// URL → 本地绝对路径（非 file 协议返回 null）。 */
export function localAbsolutePathFromFileUrl(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed.toLowerCase().startsWith('file://')) return null
  try {
    const url = new URL(trimmed)
    let pathname = tryDecodeURIComponent(url.pathname)
    if (/^\/[A-Za-z]:/.test(pathname)) pathname = pathname.slice(1)
    const normalized = stripPathLineSuffix(pathname.replace(/\\/g, '/')).path
    return normalized || null
  } catch {
    return null
  }
}

/** 行内代码内容「整段就是一个项目文件路径」时解析成 token；夹杂其他内容一律不认。 */
function parseInlineCodeToken(content: string): { token: string; path: string; line: number | null; column: number | null } | null {
  return parseFileRefTextToken(content)
}

/** 整段文本恰好是一个 `path[:行号[:列]]` token 时解析；夹杂其他内容返回 null。 */
export function parseFileRefTextToken(text: string): { token: string; path: string; line: number | null; column: number | null } | null {
  const raw = text.trim()
  if (!raw) return null
  const matches = [...raw.matchAll(FILE_PATH_TOKEN_PATTERN)]
  if (matches.length !== 1) return null
  const match = matches[0]
  if ((match.index ?? 0) !== 0) return null
  const token = cleanToken(match[0])
  if (token !== raw) return null
  const suffix = `${match[1] ? `:${match[1]}` : ''}${match[2] ? `:${match[2]}` : ''}`
  const path = cleanToken(match[0].slice(0, match[0].length - suffix.length))
  if (!looksLikeFilePath(path)) return null
  return { token, path, line: match[1] ? Number(match[1]) : null, column: match[2] ? Number(match[2]) : null }
}

/**
 * 引用胶囊的展示文本：只留「文件名:行号[:列]」。
 * 完整路径由调用方放进 hover 提示，点击仍走链接 href，不受展示文本影响。
 */
export function buildProjectFileRefDisplayLabel(path: string, line: number | null, column: number | null): string {
  const base = fileNameFromRelativePath(path)
  const lineSuffix = line && line > 0 ? `:${line}` : ''
  const columnSuffix = lineSuffix && column && column > 0 ? `:${column}` : ''
  return `${base}${lineSuffix}${columnSuffix}`
}

/** 从文本中提取项目文件 token 候选（跳过围栏代码，默认也跳过行内代码；链接内的 label 也一并收集用于 stat 复用）。 */
export function extractInlineFileLinkTokens(text: string, options: InlineFileLinkOptions = {}): Array<{ token: string; path: string; line: number | null; column: number | null }> {
  if (!text) return []
  const includeInlineCode = options.includeInlineCode === true
  const withoutFences = includeInlineCode ? text.replace(FENCED_REGION_PATTERN, ' ') : text
  const stripped = includeInlineCode ? withoutFences.replace(INLINE_CODE_SPAN_PATTERN, ' ') : text.replace(PROTECTED_REGION_PATTERN, ' ')
  const seen = new Set<string>()
  const tokens: Array<{ token: string; path: string; line: number | null; column: number | null }> = []
  for (const match of stripped.matchAll(FILE_PATH_TOKEN_PATTERN)) {
    const raw = cleanToken(match[0])
    if (!raw || seen.has(raw)) continue
    seen.add(raw)
    const suffix = `${match[1] ? `:${match[1]}` : ''}${match[2] ? `:${match[2]}` : ''}`
    const path = cleanToken(match[0].slice(0, match[0].length - suffix.length))
    if (!looksLikeFilePath(path)) continue
    const line = match[1] ? Number(match[1]) : null
    const column = match[2] ? Number(match[2]) : null
    tokens.push({ token: raw, path, line, column })
  }
  if (includeInlineCode) {
    for (const match of withoutFences.matchAll(INLINE_CODE_SPAN_PATTERN)) {
      const parsed = parseInlineCodeToken(match[1] ?? '')
      if (!parsed || seen.has(parsed.token)) continue
      seen.add(parsed.token)
      tokens.push(parsed)
    }
  }
  return tokens
}

/**
 * 把已验证的 `path[:line]` 纯文本 token 替换为内联引用链接。
 * 围栏代码与已有 Markdown 链接（含 transcript-ref:// 整行引用）保持原样；
 * 开了 includeInlineCode 时，整段就是一个路径的行内代码会被去掉反引号后改成链接。
 */
export function inlineProjectFileLinkTokens(text: string, resolved: ReadonlyMap<string, MarkdownFileRefTarget>, options: InlineFileLinkOptions = {}): string {
  if (!text || resolved.size === 0) return text
  const includeInlineCode = options.includeInlineCode === true
  const regionPattern = includeInlineCode ? FENCED_REGION_PATTERN : PROTECTED_REGION_PATTERN
  let result = ''
  let cursor = 0

  const processPlainRegion = (start: number, end: number): string => {
    const region = text.slice(start, end)
    const replacements: Array<{ start: number; end: number; replacement: string }> = []

    // 已有链接整段保护，避免改写 label 或嵌套替换。
    const protectedSpans: Array<{ start: number; end: number }> = []
    for (const match of region.matchAll(MARKDOWN_LINK_SPAN_PATTERN)) {
      const matchIndex = match.index ?? 0
      protectedSpans.push({ start: matchIndex, end: matchIndex + match[0].length })
    }

    // 行内代码：整个 span 替换（连反引号一起去掉），只认「整段就是一个路径」的那些。
    if (includeInlineCode) {
      for (const match of region.matchAll(INLINE_CODE_SPAN_PATTERN)) {
        const matchIndex = match.index ?? 0
        const spanEnd = matchIndex + match[0].length
        if (protectedSpans.some((span) => matchIndex < span.end && spanEnd > span.start)) continue
        protectedSpans.push({ start: matchIndex, end: spanEnd })
        const parsed = parseInlineCodeToken(match[1] ?? '')
        const target = parsed ? resolved.get(parsed.token) : undefined
        if (!parsed || !target) continue
        replacements.push({ start: matchIndex, end: spanEnd, replacement: `[${parsed.token}](${buildProjectFileRefHref(target.relativePath, target.line)})` })
      }
    }

    for (const match of region.matchAll(FILE_PATH_TOKEN_PATTERN)) {
      const matchIndex = match.index ?? 0
      const tokenEnd = matchIndex + match[0].length
      if (protectedSpans.some((span) => matchIndex < span.end && tokenEnd > span.start)) continue
      const token = cleanToken(match[0])
      const target = token ? resolved.get(token) : undefined
      if (!token || !target) continue
      replacements.push({ start: matchIndex, end: matchIndex + token.length, replacement: `[${token}](${buildProjectFileRefHref(target.relativePath, target.line)})` })
    }

    replacements.sort((a, b) => a.start - b.start)
    let out = ''
    let spanCursor = 0
    for (const span of replacements) {
      if (span.start < spanCursor) continue
      out += region.slice(spanCursor, span.start) + span.replacement
      spanCursor = span.end
    }
    return out + region.slice(spanCursor)
  }

  for (const match of text.matchAll(regionPattern)) {
    const regionStart = match.index ?? 0
    const regionEnd = regionStart + match[0].length
    result += processPlainRegion(cursor, regionStart) + text.slice(regionStart, regionEnd)
    cursor = regionEnd
  }
  result += processPlainRegion(cursor, text.length)
  return result
}

export function buildProjectFileRefHref(relativePath: string, line: number | null): string {
  return `${PROJECT_FILE_REF_SCHEME}${encodeURIComponent(relativePath)}/${line && line > 0 ? line : 0}`
}

export function parseProjectFileRefHref(href: string): { relativePath: string; line: number | null } | null {
  const trimmed = href.trim()
  if (!trimmed.toLowerCase().startsWith(PROJECT_FILE_REF_SCHEME)) return null
  const body = trimmed.slice(PROJECT_FILE_REF_SCHEME.length)
  const splitIndex = body.lastIndexOf('/')
  if (splitIndex <= 0) return null
  const relativePath = tryDecodeURIComponent(body.slice(0, splitIndex))
  if (!relativePath) return null
  const lineValue = Number(body.slice(splitIndex + 1))
  return { relativePath, line: Number.isFinite(lineValue) && lineValue > 0 ? lineValue : null }
}

/**
 * 校验文本中的文件 token 是否真实存在于项目内（token → 项目相对引用目标）。
 * 转录页显示层预处理用；结果按 (projectPath, text) 缓存。
 */
export function useVerifiedInlineFileLinks(projectPath: string, text: string, options: InlineFileLinkOptions = {}): ReadonlyMap<string, MarkdownFileRefTarget> {
  const [resolved, setResolved] = useState<ReadonlyMap<string, MarkdownFileRefTarget>>(() => new Map())
  const includeInlineCode = options.includeInlineCode === true
  const tokens = useMemo(() => extractInlineFileLinkTokens(text, { includeInlineCode }), [text, includeInlineCode])

  useEffect(() => {
    if (!projectPath || tokens.length === 0) {
      setResolved((current) => (current.size === 0 ? current : new Map()))
      return
    }
    let cancelled = false
    void (async () => {
      const next = new Map<string, MarkdownFileRefTarget>()
      for (const item of tokens) {
        const relativePath = resolveCandidateRelativePath(projectPath, item.path)
        if (!relativePath) continue
        try {
          await window.electronAPI.statProjectFile(projectPath, relativePath)
        } catch {
          continue
        }
        if (cancelled) return
        next.set(item.token, { relativePath, line: item.line, column: item.column })
      }
      if (!cancelled) setResolved(next)
    })()
    return () => {
      cancelled = true
    }
  }, [projectPath, tokens])

  return resolved
}
