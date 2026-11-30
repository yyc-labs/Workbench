import { SCENE_MODULE_MAX_BYTES } from '../svg/svg-sanitizer'
import { hashSvgText } from '../svg/svg-loader'

/**
 * `type: 'text'` 模块的纯函数生成器：Markdown / 纯文本文件 → 一张可绘制 SVG 卡片。
 *
 * 这里只做适合场景格子的 Markdown 子集：标题、列表、引用、粗体、斜体、行内代码和链接文字。
 * 目标不是复刻完整 Markdown 视图，而是让说明卡在画布上仍然读得出层级；复杂排版仍交给代码页的 Markdown 视图。
 */

const TEXT_MODULE_DEFAULT_WIDTH = 320
const TEXT_MODULE_MAX_WIDTH = 1600
const TEXT_MODULE_PADDING = 18
const TEXT_MODULE_TITLE_FONT = 15
const TEXT_MODULE_BODY_FONT = 13
const TEXT_MODULE_LINE_HEIGHT = 20
const TEXT_MODULE_TITLE_GAP = 10
const TEXT_MODULE_MARKER_GAP = 6
const TEXT_MODULE_QUOTE_INDENT = 14
/** 超长文件截断到此行数，避免一个日志文件把整张画布压垮。 */
const TEXT_MODULE_MAX_LINES = 240

type InlineKind = 'normal' | 'code' | 'strong' | 'emphasis' | 'link' | 'marker'
type InlineSegment = { text: string; kind: InlineKind; fontSize: number }
type RenderedLine = { segments: InlineSegment[]; x: number; y: number; fontSize: number; lineHeight: number; heading: boolean }

const HEADING_FONTS: Record<number, number> = { 1: 17, 2: 16, 3: 15, 4: 14, 5: 13, 6: 13 }

const INLINE_PATTERNS: Array<{ pattern: RegExp; kind: InlineKind; textGroup: number }> = [
  { pattern: /^`([^`]+)`/, kind: 'code', textGroup: 1 },
  { pattern: /^\*\*([^*]+)\*\*/, kind: 'strong', textGroup: 1 },
  { pattern: /^__([^_]+)__/, kind: 'strong', textGroup: 1 },
  { pattern: /^\*([^*]+)\*/, kind: 'emphasis', textGroup: 1 },
  { pattern: /^_([^_]+)_/, kind: 'emphasis', textGroup: 1 },
  { pattern: /^\[([^\]]+)\]\([^)]*\)/, kind: 'link', textGroup: 1 },
]

function escapeXmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 中日韩与全角按整宽、其余按半宽估算，和标签胶囊用同一套粗算。 */
function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0
  for (const char of text) units += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(char) ? 1 : 0.55
  return units * fontSize
}

function parseInlineSegments(text: string, fontSize: number, literal = false): InlineSegment[] {
  if (literal || !text) return [{ text, kind: literal ? 'code' : 'normal', fontSize }]
  const segments: InlineSegment[] = []
  let buffer = ''
  let index = 0
  const flush = () => {
    if (!buffer) return
    segments.push({ text: buffer, kind: 'normal', fontSize })
    buffer = ''
  }
  while (index < text.length) {
    const rest = text.slice(index)
    const match = INLINE_PATTERNS.map((entry) => ({ entry, matched: entry.pattern.exec(rest) })).find((candidate) => candidate.matched)
    if (!match?.matched) {
      buffer += text[index]
      index += 1
      continue
    }
    flush()
    segments.push({ text: match.matched[match.entry.textGroup], kind: match.entry.kind, fontSize: match.entry.kind === 'code' ? fontSize - 0.5 : fontSize })
    index += match.matched[0].length
  }
  flush()
  return segments.length > 0 ? segments : [{ text: '', kind: 'normal', fontSize }]
}

/** 长到一整行都放不下的 token（路径、哈希）按字符硬切，否则文本会横向溢出卡片。 */
function splitSegment(segment: InlineSegment, maxWidth: number): InlineSegment[] {
  if (!segment.text) return []
  if (estimateTextWidth(segment.text, segment.fontSize) <= maxWidth) return [segment]
  const pieces: InlineSegment[] = []
  for (const token of segment.text.split(/(\s+)/)) {
    if (!token || estimateTextWidth(token, segment.fontSize) <= maxWidth) {
      pieces.push({ ...segment, text: token })
      continue
    }
    let run = ''
    for (const char of token) {
      if (run && estimateTextWidth(run + char, segment.fontSize) > maxWidth) {
        pieces.push({ ...segment, text: run })
        run = char
        continue
      }
      run += char
    }
    if (run) pieces.push({ ...segment, text: run })
  }
  return pieces
}

function wrapInlineSegments(segments: InlineSegment[], maxWidth: number): InlineSegment[][] {
  const lines: InlineSegment[][] = []
  let current: InlineSegment[] = []
  let currentWidth = 0

  for (const segment of segments) {
    for (const piece of splitSegment(segment, maxWidth)) {
      let nextPiece = piece
      const pieceWidth = estimateTextWidth(nextPiece.text, nextPiece.fontSize)
      if (current.length > 0 && currentWidth + pieceWidth > maxWidth) {
        lines.push(current)
        current = []
        currentWidth = 0
        nextPiece = { ...nextPiece, text: nextPiece.text.replace(/^\s+/, '') }
      }
      if (!nextPiece.text) continue
      current.push(nextPiece)
      currentWidth += estimateTextWidth(nextPiece.text, nextPiece.fontSize)
    }
  }
  if (current.length > 0) lines.push(current)
  return lines.length > 0 ? lines : [[{ text: '', kind: 'normal', fontSize: segments[0]?.fontSize ?? TEXT_MODULE_BODY_FONT }]]
}

type BlockOptions = {
  width: number
  content: string
  fontSize?: number
  lineHeight?: number
  indent?: number
  marker?: string
  heading?: boolean
  literal?: boolean
}

function addBlockLines(lines: RenderedLine[], options: BlockOptions): void {
  const fontSize = options.fontSize ?? TEXT_MODULE_BODY_FONT
  const lineHeight = options.lineHeight ?? TEXT_MODULE_LINE_HEIGHT
  const indent = options.indent ?? 0
  const marker = options.marker ?? ''
  const markerWidth = marker ? estimateTextWidth(marker, fontSize) + TEXT_MODULE_MARKER_GAP : 0
  const x = TEXT_MODULE_PADDING + indent + markerWidth
  const availableWidth = Math.max(40, options.width - x - TEXT_MODULE_PADDING)
  const segments = parseInlineSegments(options.content, fontSize, options.literal)
  const wrapped = wrapInlineSegments(segments, availableWidth)

  wrapped.forEach((wrappedSegments, index) => {
    const lineSegments = index === 0 && marker ? [{ text: marker, kind: 'marker' as const, fontSize }, ...wrappedSegments] : wrappedSegments
    lines.push({ segments: lineSegments, x, y: 0, fontSize, lineHeight, heading: options.heading === true })
  })
}

function parseMarkdownLines(source: string, width: number): RenderedLine[] {
  const lines: RenderedLine[] = []
  let inCodeBlock = false
  let orderedIndex = 0

  for (const rawLine of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trimEnd()
    const trimmed = line.trim()

    if (/^```/.test(trimmed)) {
      inCodeBlock = !inCodeBlock
      continue
    }
    if (inCodeBlock) {
      addBlockLines(lines, { width, content: rawLine, fontSize: TEXT_MODULE_BODY_FONT - 0.5, lineHeight: 18, literal: true })
      continue
    }
    if (!trimmed) {
      lines.push({ segments: [{ text: '', kind: 'normal', fontSize: TEXT_MODULE_BODY_FONT }], x: TEXT_MODULE_PADDING, y: 0, fontSize: TEXT_MODULE_BODY_FONT, lineHeight: 10, heading: false })
      orderedIndex = 0
      continue
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (heading) {
      if (lines.length > 0) lines.push({ segments: [{ text: '', kind: 'normal', fontSize: TEXT_MODULE_BODY_FONT }], x: TEXT_MODULE_PADDING, y: 0, fontSize: TEXT_MODULE_BODY_FONT, lineHeight: 6, heading: false })
      const level = heading[1].length
      addBlockLines(lines, { width, content: heading[2], fontSize: HEADING_FONTS[level] ?? TEXT_MODULE_BODY_FONT, lineHeight: (HEADING_FONTS[level] ?? TEXT_MODULE_BODY_FONT) + 8, heading: true })
      orderedIndex = 0
      continue
    }

    const quote = /^>\s?(.*)$/.exec(trimmed)
    if (quote) {
      addBlockLines(lines, { width, content: quote[1], indent: TEXT_MODULE_QUOTE_INDENT, lineHeight: 19 })
      continue
    }

    const unordered = /^[-*+]\s+(.*)$/.exec(trimmed)
    if (unordered) {
      addBlockLines(lines, { width, content: unordered[1], marker: '•' })
      orderedIndex = 0
      continue
    }

    const ordered = /^(\d+)\.\s+(.*)$/.exec(trimmed)
    if (ordered) {
      orderedIndex = Number(ordered[1])
      addBlockLines(lines, { width, content: ordered[2], marker: `${orderedIndex}.` })
      continue
    }

    addBlockLines(lines, { width, content: trimmed })
    orderedIndex = 0
  }

  return lines
}

export type SceneTextModuleInput = {
  source: string
  /** 卡片首行标题；缺省时只渲染正文。 */
  title: string | null
  /** 由 `instance.size` 或清单 viewBox 推导的格宽，落在 [240, 1600]。 */
  width?: number
}

export type SceneTextModuleResult = { innerMarkup: string; viewBox: string; width: number; height: number; hash: string }

function inlineClass(kind: InlineKind): string {
  if (kind === 'code') return 'scene-text-code'
  if (kind === 'strong') return 'scene-text-strong'
  if (kind === 'emphasis') return 'scene-text-emphasis'
  if (kind === 'link') return 'scene-text-link'
  if (kind === 'marker') return 'scene-text-marker'
  return 'scene-text-normal'
}

function renderSegments(segments: InlineSegment[]): string {
  if (segments.length === 1 && segments[0].kind === 'normal') return escapeXmlText(segments[0].text)
  return segments.map((segment) => `<tspan class="${inlineClass(segment.kind)}" font-size="${segment.fontSize}">${escapeXmlText(segment.text)}</tspan>`).join('')
}

export function buildSceneTextModule(input: SceneTextModuleInput): SceneTextModuleResult {
  const rawWidth = input.width ?? TEXT_MODULE_DEFAULT_WIDTH
  const width = Math.min(TEXT_MODULE_MAX_WIDTH, Math.max(240, Math.round(rawWidth)))
  const parsedLines = parseMarkdownLines(input.source, width)
  const lines = parsedLines.slice(0, TEXT_MODULE_MAX_LINES)
  if (parsedLines.length > TEXT_MODULE_MAX_LINES) {
    lines.length = TEXT_MODULE_MAX_LINES
    lines[TEXT_MODULE_MAX_LINES - 1] = { segments: [{ text: '…', kind: 'normal', fontSize: TEXT_MODULE_BODY_FONT }], x: TEXT_MODULE_PADDING, y: 0, fontSize: TEXT_MODULE_BODY_FONT, lineHeight: TEXT_MODULE_LINE_HEIGHT, heading: false }
  }

  const titleTop = TEXT_MODULE_PADDING + TEXT_MODULE_TITLE_FONT
  const bodyTop = titleTop + (input.title ? TEXT_MODULE_TITLE_GAP + TEXT_MODULE_BODY_FONT : 0)
  let cursorY = bodyTop
  const renderedLines = lines.map((line) => {
    cursorY += line.lineHeight
    return `<text class="${line.heading ? 'scene-text-heading' : 'scene-text-body'}" x="${line.x}" y="${cursorY}" font-size="${line.fontSize}">${renderSegments(line.segments)}</text>`
  })
  const height = Math.max(120, cursorY + TEXT_MODULE_PADDING)

  const innerMarkup = [`<rect class="scene-text-card" x="0" y="0" width="${width}" height="${height}" rx="14"/>`, input.title ? `<text class="scene-text-title" x="${TEXT_MODULE_PADDING}" y="${titleTop}" font-size="${TEXT_MODULE_TITLE_FONT}">${escapeXmlText(input.title)}</text>` : '', ...renderedLines].join('')

  return { innerMarkup, viewBox: `0 0 ${width} ${height}`, width, height, hash: hashSvgText(`${innerMarkup}\n${width} ${height}`) }
}

/** 超长正文文件在读之前就按字节上限拒绝，别把整份日志搬进 SVG 文本节点。 */
export function isSceneTextSourceOversized(source: string): boolean {
  return new TextEncoder().encode(source).byteLength > SCENE_MODULE_MAX_BYTES
}
