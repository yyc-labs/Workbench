import type { Element as HastElement } from 'hast'
import { Check, Copy, ExternalLink, Folder, Globe, Maximize2 } from 'lucide-react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Children, createElement, isValidElement, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { Components, ExtraProps } from 'react-markdown'
import ReactMarkdown from 'react-markdown'
import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism'
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism'
import { containsLinkSyntax, extractTranscriptRefHref, splitFileLinkTarget } from '../../../shared/markdownFileLinkRef'
import { projectIdFromPath } from '../../../shared/rules'
import { FileIcon } from '../../components/FileIcon'
import { ImagePreviewLightbox } from '../../components/ImagePreviewLightbox'
import { useI18n } from '../../i18n'
import { resolveCandidateRelativePath } from '../../lib/agentHistoryFileLinks'
import { buildProjectFileRefDisplayLabel, localAbsolutePathFromFileUrl, parseFileRefTextToken, parseMarkdownLinkRefLine, parseProjectFileRefHref } from '../../lib/markdownProjectFileLink'
import { fileNameFromRelativePath, joinProjectPath } from '../../lib/projectPaths'
import { isSvgImageSrc, pinSvgImageIntrinsicSize } from '../../lib/svgImageIntrinsicSize'
import { copyTextToClipboard } from './code.clipboard'
import { buildYycWorkbenchPreviewUrl } from './code.helpers'
import { MarkdownLinkMenuContext } from './code.markdownLinkMenu'
import { MermaidBlock } from './code.markdownMermaid'
import { extractHastText, MARKDOWN_PREVIEW_SCROLL_ROOT_SELECTOR, scrollMarkdownPreviewToAnchor, slugifyMarkdownHeading } from './code.markdownShared'
import { createSourceTrackedBlockComponent, createStructuredBlockComponent, getSourceLineDataProps, type MarkdownStructuredBlockClickPayload, type MarkdownStructuredBlockKind, type SourceLineDataProps } from './code.markdownStructuredBlocks'
import { decodeMarkdownUrlPathSafely, isWindowsAbsolutePath, normalizeAbsoluteMarkdownFileUrl, toFileUrlFromAbsolutePath } from './code.markdownUrls'
import { useMarkdownNearViewport } from './code.markdownVisibility'
import { endProjectPathDrag, writeProjectPathDragLine, writeProjectPathsToDataTransfer } from './code.treeDrag'

export type {
  MarkdownStructuredBlockClickPayload,
  MarkdownStructuredBlockKind,
  SourceLineDataProps,
} from './code.markdownStructuredBlocks'

const MARKDOWN_DISABLE_SYNTAX_HIGHLIGHT_CHAR_THRESHOLD = 180_000
const MARKDOWN_DISABLE_SYNTAX_HIGHLIGHT_LINE_THRESHOLD = 3500
const MARKDOWN_CODE_BLOCK_DISABLE_HIGHLIGHT_CHAR_THRESHOLD = 40_000
const MARKDOWN_CODE_BLOCK_DISABLE_HIGHLIGHT_LINE_THRESHOLD = 700
const MARKDOWN_CODE_BLOCK_PRELOAD_ROOT_MARGIN = '320px 0px'
export const MARKDOWN_PASTE_IMAGE_DIRECTORY = '.attachments'
const MARKDOWN_PREVIEW_SOURCE_LINE_SELECTOR = '[data-source-start-line][data-source-end-line]'
const MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS = 'code-markdown-source-reveal'
const MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_DURATION_MS = 1800

export type MarkdownCodeBlockExpandPayload = {
  codeText: string
  language: string
}

function normalizePathSegments(value: string): string[] {
  return value
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
}

export function dirnameFromRelativePath(relativePath: string): string {
  const segments = normalizePathSegments(relativePath)
  if (segments.length <= 1) return ''
  return segments.slice(0, -1).join('/')
}

export function joinPosixPaths(...values: string[]): string {
  const segments: string[] = []
  for (const value of values) {
    segments.push(...normalizePathSegments(value))
  }
  return segments.join('/')
}

export function relativePosixPath(fromDirectory: string, toPath: string): string {
  const from = normalizePathSegments(fromDirectory)
  const to = normalizePathSegments(toPath)

  let shared = 0
  const sharedMax = Math.min(from.length, to.length)
  while (shared < sharedMax && from[shared] === to[shared]) {
    shared += 1
  }

  const upSegments = from.slice(shared).map(() => '..')
  const downSegments = to.slice(shared)
  const result = [...upSegments, ...downSegments].join('/')
  return result || '.'
}

export function sanitizeMarkdownImageAlt(relativePath: string): string {
  const fileName = fileNameFromRelativePath(relativePath)
  const withoutExtension = fileName.replace(/\.[A-Za-z0-9]+$/, '').trim()
  const safe = withoutExtension.replace(/[[\]\r\n]+/g, ' ').trim()
  return safe || 'image'
}

export function normalizeMarkdownImageExtensionFromMime(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase()
  if (normalized === 'image/jpeg') return 'jpg'
  if (normalized === 'image/png') return 'png'
  if (normalized === 'image/gif') return 'gif'
  if (normalized === 'image/webp') return 'webp'
  if (normalized === 'image/bmp') return 'bmp'
  if (normalized === 'image/svg+xml') return 'svg'
  if (normalized === 'image/tiff') return 'tiff'
  return 'png'
}

export function parseImageFileFromClipboardEvent(event: ClipboardEvent): File | null {
  const clipboardData = event.clipboardData
  const items = clipboardData?.items
  if (!items || items.length <= 0) return null

  for (const item of items) {
    if (!item.type.startsWith('image/')) continue
    const imageFile = item.getAsFile()
    if (imageFile) return imageFile
  }
  return null
}

function trimMarkdownUrlWrapper(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length > 2) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function stripMarkdownImageDestinationSuffix(rawDestination: string): string {
  const compact = rawDestination.trim()
  if (!compact) return ''
  const firstWhitespace = compact.search(/\s/)
  if (firstWhitespace >= 0) {
    return compact.slice(0, firstWhitespace)
  }
  return compact
}

export function isDirectImageSrc(value: string): boolean {
  const lower = value.toLowerCase()
  return lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('yyc-workbench:')
}

/**
 * Markdown 图片若落在项目根目录内，改用 yyc-workbench:// 协议流式加载，
 * 避免 readLocalImageAsDataUrl 的体积上限和 base64 内存开销（大 GIF 必需）。
 */
export function toProjectWorkbenchImageUrl(resolvedSrc: string, projectRootPath: string): string {
  if (!projectRootPath || !/^file:\/\/\/[A-Za-z]:\//i.test(resolvedSrc)) return ''

  const rootNormalized = projectRootPath.trim().replace(/\\/g, '/')
  const rootMatch = /^([A-Za-z]:)\/(.+)$/.exec(rootNormalized)
  if (!rootMatch) return ''

  let imageBody: string
  try {
    imageBody = decodeURIComponent(resolvedSrc.replace(/^file:\/\/\/[A-Za-z]:\//i, ''))
  } catch {
    return ''
  }

  const rootBody = rootMatch[2].replace(/\/+$/, '')
  if (!imageBody.toLowerCase().startsWith(`${rootBody.toLowerCase()}/`)) return ''

  const relativePath = imageBody.slice(rootBody.length + 1)
  if (!relativePath) return ''
  return buildYycWorkbenchPreviewUrl(projectIdFromPath(projectRootPath), relativePath)
}

export function resolveMarkdownImageSrc(rawSrc: string, projectRootPath: string, activeFilePath: string | null): string {
  const trimmed = stripMarkdownImageDestinationSuffix(trimMarkdownUrlWrapper(rawSrc))
  if (!trimmed) return ''

  const absoluteFileUrl = normalizeAbsoluteMarkdownFileUrl(trimmed)
  if (absoluteFileUrl) {
    return absoluteFileUrl
  }

  const lower = trimmed.toLowerCase()
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('file:') || lower.startsWith('ide-local-image:')) {
    return trimmed
  }

  if (isWindowsAbsolutePath(trimmed) || trimmed.startsWith('/')) {
    const directAbsoluteFileUrl = toFileUrlFromAbsolutePath(trimmed)
    return directAbsoluteFileUrl || trimmed
  }

  if (!projectRootPath) return trimmed

  const activeDirectory = activeFilePath ? dirnameFromRelativePath(activeFilePath) : ''
  const relativeToProject = activeDirectory ? joinPosixPaths(activeDirectory, trimmed) : joinPosixPaths(trimmed)

  const absolutePath = joinProjectPath(projectRootPath, relativeToProject)
  const projectAbsoluteFileUrl = toFileUrlFromAbsolutePath(absolutePath)
  return projectAbsoluteFileUrl || trimmed
}

export function resolveMonacoTheme(themeMode: 'system' | 'light' | 'dark'): 'vs' | 'vs-dark' {
  if (themeMode === 'dark') return 'vs-dark'
  if (themeMode === 'light') return 'vs'
  return 'vs'
}

function normalizeSyntaxLanguage(value: string | null | undefined): string {
  const raw = (value ?? '').trim().toLowerCase()
  if (!raw) return 'text'

  if (raw === 'ts') return 'typescript'
  if (raw === 'tsx') return 'tsx'
  if (raw === 'js') return 'javascript'
  if (raw === 'jsx') return 'jsx'
  if (raw === 'sh' || raw === 'shell') return 'bash'
  if (raw === 'yml') return 'yaml'
  if (raw === 'md') return 'markdown'
  if (raw === 'py') return 'python'
  if (raw === 'rb') return 'ruby'
  if (raw === 'rs') return 'rust'
  if (raw === 'kt') return 'kotlin'
  if (raw === 'cs') return 'csharp'
  if (raw === 'ps1') return 'powershell'
  return raw
}

function extractCodeLanguageFromClassName(className?: string): string | null {
  const match = /language-([A-Za-z0-9_+-]+)/.exec(className ?? '')
  return match?.[1] ?? null
}

function extractPlainTextFromReactNode(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) {
    return node.map((child) => extractPlainTextFromReactNode(child)).join('')
  }
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode }
    return extractPlainTextFromReactNode(props.children)
  }
  return ''
}

function extractCodeBlockFromPreChildren(children: ReactNode): { codeText: string; language: string } | null {
  const childNodes = Children.toArray(children)
  if (childNodes.length !== 1) return null

  const onlyChild = childNodes[0]
  if (!isValidElement(onlyChild)) {
    return null
  }

  const codeProps = onlyChild.props as {
    className?: string
    children?: ReactNode
    node?: { tagName?: string }
  }
  if (codeProps.node?.tagName !== 'code' && onlyChild.type !== 'code') {
    return null
  }

  const codeText = extractPlainTextFromReactNode(codeProps.children).replace(/\n$/, '')
  const language = normalizeSyntaxLanguage(extractCodeLanguageFromClassName(codeProps.className))
  return { codeText, language }
}

export function formatCodeLanguageLabel(language: string, t: ReturnType<typeof useI18n>['t']): string {
  const normalized = normalizeSyntaxLanguage(language)
  if (normalized === 'text') {
    return t('codeMarkdown.plainText')
  }
  if (normalized === 'bash') {
    return 'Bash'
  }
  if (normalized === 'javascript') {
    return 'JavaScript'
  }
  if (normalized === 'typescript') {
    return 'TypeScript'
  }
  if (normalized === 'jsx') {
    return 'JSX'
  }
  if (normalized === 'tsx') {
    return 'TSX'
  }
  if (normalized === 'json') {
    return 'JSON'
  }
  if (normalized === 'yaml') {
    return 'YAML'
  }
  if (normalized === 'markdown') {
    return 'Markdown'
  }
  if (normalized === 'python') {
    return 'Python'
  }
  if (normalized === 'csharp') {
    return 'C#'
  }
  if (normalized === 'cpp') {
    return 'C++'
  }
  if (normalized === 'plaintext') {
    return t('codeMarkdown.plainText')
  }
  return normalized.toUpperCase()
}

function countTextLines(value: string): number {
  if (!value) return 0
  let count = 1
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) === 10) count += 1
  }
  return count
}

export function shouldDisableMarkdownSyntaxHighlight(markdown: string): boolean {
  if (markdown.length > MARKDOWN_DISABLE_SYNTAX_HIGHLIGHT_CHAR_THRESHOLD) return true
  return countTextLines(markdown) > MARKDOWN_DISABLE_SYNTAX_HIGHLIGHT_LINE_THRESHOLD
}

function canHighlightMarkdownCodeBlock(codeText: string): boolean {
  if (codeText.length > MARKDOWN_CODE_BLOCK_DISABLE_HIGHLIGHT_CHAR_THRESHOLD) return false
  return countTextLines(codeText) <= MARKDOWN_CODE_BLOCK_DISABLE_HIGHLIGHT_LINE_THRESHOLD
}

function parseSourceLineAttribute(value: string | null): number | null {
  if (!value) return null
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : null
}

export function revealMarkdownPreviewSourceLine(container: HTMLElement, lineNumber: number): boolean {
  const targetLine = Math.max(1, Math.floor(lineNumber))
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(MARKDOWN_PREVIEW_SOURCE_LINE_SELECTOR))

  if (candidates.length <= 0) return false

  let containing: { element: HTMLElement; lineSpan: number } | null = null
  let nextClosest: { element: HTMLElement; startLine: number } | null = null
  let previousClosest: { element: HTMLElement; endLine: number } | null = null

  for (const element of candidates) {
    const startLine = parseSourceLineAttribute(element.getAttribute('data-source-start-line'))
    const endLine = parseSourceLineAttribute(element.getAttribute('data-source-end-line'))
    if (startLine == null || endLine == null) continue

    if (startLine <= targetLine && targetLine <= endLine) {
      const lineSpan = Math.max(0, endLine - startLine)
      if (!containing || lineSpan <= containing.lineSpan) {
        containing = { element, lineSpan }
      }
      continue
    }

    if (startLine > targetLine && (!nextClosest || startLine < nextClosest.startLine)) {
      nextClosest = { element, startLine }
    }

    if (endLine < targetLine && (!previousClosest || endLine > previousClosest.endLine)) {
      previousClosest = { element, endLine }
    }
  }

  const target = containing?.element ?? nextClosest?.element ?? previousClosest?.element
  if (!target) return false

  const highlighted = container.querySelectorAll<HTMLElement>(`.${MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS}`)
  highlighted.forEach((element) => {
    element.classList.remove(MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS)
  })

  target.classList.add(MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS)
  window.setTimeout(() => {
    target.classList.remove(MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_CLASS)
  }, MARKDOWN_PREVIEW_REVEAL_HIGHLIGHT_DURATION_MS)
  target.scrollIntoView({ behavior: 'auto', block: 'center', inline: 'nearest' })
  return true
}

function shouldOpenInSystemBrowser(href: string): boolean {
  const value = href.trim().toLowerCase()
  return value.startsWith('http://') || value.startsWith('https://') || value.startsWith('file://') || value.startsWith('mailto:') || value.startsWith('tel:')
}

function AsyncMarkdownImage({ resolvedSrc, projectPath, alt, props }: { resolvedSrc: string; projectPath: string; alt: string; props: Omit<JSX.IntrinsicElements['img'], 'src' | 'alt'> }) {
  const { t } = useI18n()
  const [imageRef, isNearViewport] = useMarkdownNearViewport<HTMLElement>(MARKDOWN_CODE_BLOCK_PRELOAD_ROOT_MARGIN)
  const [displaySrc, setDisplaySrc] = useState(() => toProjectWorkbenchImageUrl(resolvedSrc, projectPath) || (isDirectImageSrc(resolvedSrc) ? resolvedSrc : ''))
  const [isPreviewOpen, setIsPreviewOpen] = useState(false)
  const isSvgImage = isSvgImageSrc(resolvedSrc) || isSvgImageSrc(displaySrc)

  useEffect(() => {
    let cancelled = false

    const workbenchSrc = toProjectWorkbenchImageUrl(resolvedSrc, projectPath)
    if (workbenchSrc || isDirectImageSrc(resolvedSrc)) {
      setDisplaySrc(workbenchSrc || resolvedSrc)
      return () => {
        cancelled = true
      }
    }

    if (!resolvedSrc) {
      setDisplaySrc('')
      return () => {
        cancelled = true
      }
    }

    if (!isNearViewport) {
      return () => {
        cancelled = true
      }
    }

    setDisplaySrc('')
    void window.electronAPI
      .readLocalImageAsDataUrl(resolvedSrc)
      .then((dataUrl) => {
        if (cancelled) return
        setDisplaySrc(dataUrl)
      })
      .catch(() => {
        if (cancelled) return
        setDisplaySrc('')
      })

    return () => {
      cancelled = true
    }
  }, [isNearViewport, resolvedSrc, projectPath])

  if (!displaySrc) {
    return (
      <span ref={imageRef} className="code-markdown-image-placeholder text-xs text-[color:var(--color-muted-foreground)]">
        [image unavailable]
      </span>
    )
  }

  const openPreview = () => {
    setIsPreviewOpen(true)
  }

  return (
    <>
      <img
        ref={imageRef}
        {...props}
        src={displaySrc}
        alt={alt}
        draggable={false}
        loading="lazy"
        className={[props.className, 'code-markdown-previewable-image'].filter(Boolean).join(' ')}
        role="button"
        tabIndex={0}
        title={t('codeMarkdown.imageExpand')}
        onLoad={(event) => {
          // Percentage-rooted svgs collapse to 0x0 inside max-content preview
          // chains (structured preview modal); pin intrinsic px when needed.
          if (isSvgImage) pinSvgImageIntrinsicSize(event)
        }}
        onError={() => {
          setDisplaySrc('')
        }}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          openPreview()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          openPreview()
        }}
      />
      <ImagePreviewLightbox open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} src={displaySrc} title={alt || t('codeMarkdown.imagePreviewTitle')} />
    </>
  )
}

type MarkdownCodeBlockProps = {
  codeText: string
  language: string
  projectPath?: string
  themeMode: 'light' | 'dark'
  enableSyntaxHighlight: boolean
  enableMermaidInlineZoom: boolean
  onCodeBlockExpand?: (payload: MarkdownCodeBlockExpandPayload) => void
  onStructuredBlockClick?: (payload: MarkdownStructuredBlockClickPayload) => void
  sourceLineProps?: SourceLineDataProps
}

function StandardMarkdownCodeBlock({ codeText, language, themeMode, enableSyntaxHighlight, onCodeBlockExpand, onContextMenu, sourceLineProps, toolbarNote }: MarkdownCodeBlockProps & { onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void; toolbarNote?: string }) {
  const { t } = useI18n()
  const [copyStatus, setCopyStatus] = useState<'idle' | 'success' | 'error'>('idle')
  // Regular code blocks render their tokenized DOM immediately. The per-block
  // size guard keeps pathological generated blocks on the lightweight path.
  const shouldRenderSyntax = enableSyntaxHighlight && canHighlightMarkdownCodeBlock(codeText)

  useEffect(() => {
    if (copyStatus === 'idle') return
    const timer = window.setTimeout(() => {
      setCopyStatus('idle')
    }, 1500)
    return () => {
      window.clearTimeout(timer)
    }
  }, [copyStatus])

  const handleCopy = useCallback(async () => {
    const ok = await copyTextToClipboard(codeText)
    setCopyStatus(ok ? 'success' : 'error')
  }, [codeText])
  const handleExpand = useCallback(() => {
    onCodeBlockExpand?.({ codeText, language })
  }, [codeText, language, onCodeBlockExpand])
  const canExpand = typeof onCodeBlockExpand === 'function'

  const copyLabel = copyStatus === 'success' ? t('codeMarkdown.copied') : copyStatus === 'error' ? t('codeMarkdown.copyFailed') : t('codeMarkdown.copy')
  const expandLabel = t('codeMarkdown.expand')
  const codeLanguageLabel = formatCodeLanguageLabel(language, t)

  return (
    <div className="code-markdown-syntax-wrap" onContextMenu={onContextMenu} {...sourceLineProps}>
      <div className="code-markdown-code-toolbar">
        <span className="code-markdown-code-language" title={codeLanguageLabel}>
          {codeLanguageLabel}
        </span>
        {toolbarNote && <span className="min-w-0 truncate text-[11px] text-[color:var(--color-muted-foreground)]">{toolbarNote}</span>}
        <div className="code-markdown-code-actions">
          {canExpand && (
            <button type="button" className="code-markdown-code-action-btn" onClick={handleExpand} title={expandLabel} aria-label={expandLabel}>
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            className={`code-markdown-copy-btn ${copyStatus === 'success' ? 'is-success' : copyStatus === 'error' ? 'is-error' : ''}`}
            onClick={() => {
              void handleCopy()
            }}
            title={copyLabel}
          >
            {copyStatus === 'success' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copyLabel}</span>
          </button>
        </div>
      </div>

      {shouldRenderSyntax ? (
        <SyntaxHighlighter language={language} style={themeMode === 'dark' ? oneDark : oneLight} PreTag="div" className="code-markdown-syntax-block" customStyle={{ margin: 0, borderRadius: 10, paddingTop: 44 }}>
          {codeText}
        </SyntaxHighlighter>
      ) : (
        <pre className="code-markdown-plain-block">
          <code className={`language-${language}`}>{codeText}</code>
        </pre>
      )}
    </div>
  )
}

const MARKDOWN_SVG_RENDER_MAX_CHARS = 40_000

function isRenderableSvgSource(codeText: string): boolean {
  const trimmed = codeText.trimStart().toLowerCase()
  if (!trimmed.startsWith('<svg') && !trimmed.startsWith('<?xml')) return false
  if (codeText.length > MARKDOWN_SVG_RENDER_MAX_CHARS) return false
  try {
    const parsed = new DOMParser().parseFromString(codeText, 'image/svg+xml')
    return !parsed.querySelector('parsererror') && Boolean(parsed.documentElement && parsed.documentElement.tagName.toLowerCase() === 'svg')
  } catch {
    return false
  }
}

/** ```svg 围栏默认渲染成画面；右键在「渲染 ⇄ 源码」间切换，非法 SVG 直接按源码显示。 */
function MarkdownSvgCodeBlock(props: MarkdownCodeBlockProps) {
  const { t } = useI18n()
  const { codeText, projectPath = '', sourceLineProps } = props
  const canRender = useMemo(() => isRenderableSvgSource(codeText), [codeText])
  const [showSource, setShowSource] = useState(!canRender)
  const svgDataUrl = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(codeText)}`, [codeText])
  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!canRender) return
      event.preventDefault()
      // Without stopPropagation the Detail page's project context menu card
      // still opens on top of the render/source toggle.
      event.stopPropagation()
      setShowSource((value) => !value)
    },
    [canRender],
  )

  if (!canRender || showSource) {
    return <StandardMarkdownCodeBlock {...props} onContextMenu={handleContextMenu} toolbarNote={canRender ? t('codeMarkdown.svgToggleHint') : t('codeMarkdown.svgRenderFailedFallback')} />
  }

  return (
    <div className="code-markdown-syntax-wrap code-markdown-svg-block" onContextMenu={handleContextMenu} title={t('codeMarkdown.svgToggleHint')} {...sourceLineProps}>
      <div className="code-markdown-code-toolbar">
        <span className="code-markdown-code-language">SVG</span>
        <span className="code-markdown-code-actions text-[11px] text-[color:var(--color-muted-foreground)]">{t('codeMarkdown.svgToggleHint')}</span>
      </div>
      <div className="code-markdown-svg-block-body">
        <AsyncMarkdownImage resolvedSrc={svgDataUrl} projectPath={projectPath} alt="SVG" props={{}} />
      </div>
    </div>
  )
}

function MarkdownCodeBlock(props: MarkdownCodeBlockProps) {
  if (props.language === 'mermaid') {
    return <MermaidBlock codeText={props.codeText} themeMode={props.themeMode} enableInlineZoom={props.enableMermaidInlineZoom} onStructuredBlockClick={props.onStructuredBlockClick} sourceLineProps={props.sourceLineProps} />
  }
  if (props.language === 'svg') {
    return <MarkdownSvgCodeBlock {...props} />
  }

  return <StandardMarkdownCodeBlock {...props} />
}

type CreateMarkdownComponentsOptions = {
  activeRelativePath: string | null
  activeInternalHref?: string | null
  /** Inline mermaid wheel zoom; disable when the preview lives inside a viewport that zooms itself (structured preview modal). */
  enableMermaidInlineZoom?: boolean
  enableMarkdownSyntaxHighlight: boolean
  lineOffset?: number
  onCodeBlockExpand?: (payload: MarkdownCodeBlockExpandPayload) => void
  onInternalLinkClick?: (href: string) => void
  onProjectFileLinkClick?: (relativePath: string, rootRelativeFallback?: string | null, line?: number) => void
  onStructuredBlockClick?: (payload: MarkdownStructuredBlockClickPayload) => void
  projectPath: string
  themeMode: 'light' | 'dark'
}

function isTranscriptReferenceHref(value: string): boolean {
  return value.trim().toLowerCase().startsWith('transcript-ref://')
}

type InternalTranscriptRefDisplay = { label: string; title: string; iconPath: string }

/**
 * 转录引用胶囊只展示「文件名:行号[:列]」，完整路径进 hover 提示。
 * 句中内联引用从 href 取路径；整行引用（`transcript-ref://<id>`）只能从 label 还原路径。
 * label 不是纯路径时返回 null，保持原文不缩短。
 */
function buildInternalTranscriptRefDisplay(href: string, labelText: string): InternalTranscriptRefDisplay | null {
  const parsedHref = parseProjectFileRefHref(href)
  const token = parsedHref ? null : parseFileRefTextToken(labelText)
  const path = parsedHref?.relativePath ?? token?.path
  if (!path) return null
  const line = parsedHref?.line ?? token?.line ?? null
  const column = token?.column ?? null
  const lineSuffix = line ? `:${line}` : ''
  const columnSuffix = lineSuffix && column ? `:${column}` : ''
  return {
    label: buildProjectFileRefDisplayLabel(path, line, column),
    title: `${path}${lineSuffix}${columnSuffix}`,
    iconPath: path,
  }
}

type MarkdownHeadingTagName = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'

function createHeadingComponentWithAnchor<TagName extends MarkdownHeadingTagName>(tagName: TagName, lineOffset: number): NonNullable<Components[TagName]> {
  return function AnchorTrackedHeading({ node, ...props }: JSX.IntrinsicElements[TagName] & ExtraProps) {
    const hastNode = node as HastElement | undefined
    const anchorId = slugifyMarkdownHeading(extractHastText(hastNode))
    const sourceLineProps = getSourceLineDataProps(hastNode, lineOffset)
    return createElement(tagName, { ...props, id: anchorId || props.id, ...sourceLineProps }, props.children)
  } as NonNullable<Components[TagName]>
}

type ProjectRelativeMarkdownLinkCandidates = {
  primary: string | null
  rootRelativeFallback: string | null
}

function resolveProjectRelativeMarkdownLinkCandidates(href: string, activeRelativePath: string | null): ProjectRelativeMarkdownLinkCandidates {
  const encodedPath = href.trim().split(/[?#]/, 1)[0]?.replace(/\\/g, '/') ?? ''
  const rawPath = decodeMarkdownUrlPathSafely(encodedPath)
  if (!rawPath || rawPath.startsWith('/') || rawPath.startsWith('//') || isWindowsAbsolutePath(rawPath) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(rawPath)) {
    return { primary: null, rootRelativeFallback: null }
  }
  // 行号/片段变体（`#L行号`、路径尾 `:行号[:列]`）由 shared/markdownFileLinkRef 统一剥离；
  // 仍含链接语法的串是存量嵌套链接残留，不是真实文件路径。
  const path = splitFileLinkTarget(rawPath).path
  if (!path || containsLinkSyntax(path)) {
    return { primary: null, rootRelativeFallback: null }
  }

  const primarySegments = activeRelativePath ? normalizePathSegments(dirnameFromRelativePath(activeRelativePath)) : []
  const rootSegments: string[] = []
  let primaryValid = true
  for (const segment of path.split('/')) {
    const normalized = segment.trim()
    if (!normalized || normalized === '.') continue
    if (normalized === '..') {
      // 主候选按规范严格折叠：越出项目根即整体放弃。
      if (primarySegments.length === 0) primaryValid = false
      else primarySegments.pop()
      // 根相对兜底钳制在项目根：AI 生成的文档常把项目根相对路径误写成 `../../` 前缀。
      rootSegments.pop()
      continue
    }
    primarySegments.push(normalized)
    rootSegments.push(normalized)
  }

  const primary = primaryValid ? primarySegments.join('/') || null : null
  const rootRelativeFallback = rootSegments.join('/') || null
  return { primary, rootRelativeFallback: rootRelativeFallback && rootRelativeFallback !== primary ? rootRelativeFallback : null }
}

type ProjectLinkTargetKind = 'file' | 'directory' | 'missing'

const PROJECT_LINK_KIND_CACHE_TTL_MS = 15_000
const PROJECT_LINK_KIND_CACHE_LIMIT = 1000
const projectLinkKindCache = new Map<string, { kind: ProjectLinkTargetKind; at: number }>()
const projectLinkKindPending = new Map<string, Promise<ProjectLinkTargetKind>>()

function projectLinkKindCacheKey(projectPath: string, relativePath: string): string {
  return `${projectPath}\n${relativePath}`
}

function readCachedProjectLinkKind(key: string): ProjectLinkTargetKind | null {
  const entry = projectLinkKindCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.at > PROJECT_LINK_KIND_CACHE_TTL_MS) {
    projectLinkKindCache.delete(key)
    return null
  }
  return entry.kind
}

function rememberProjectLinkKind(key: string, kind: ProjectLinkTargetKind): void {
  if (projectLinkKindCache.size >= PROJECT_LINK_KIND_CACHE_LIMIT) {
    const oldestKey = projectLinkKindCache.keys().next().value
    if (oldestKey !== undefined) projectLinkKindCache.delete(oldestKey)
  }
  projectLinkKindCache.set(key, { kind, at: Date.now() })
}

/** 只列一次链接的父目录来确认目标种类：比逐段下行解析轻，目录列表在主进程另有短 TTL 缓存。 */
async function resolveProjectLinkTargetKind(projectPath: string, relativePath: string): Promise<ProjectLinkTargetKind> {
  const key = projectLinkKindCacheKey(projectPath, relativePath)
  const cached = readCachedProjectLinkKind(key)
  if (cached) return cached
  const pending = projectLinkKindPending.get(key)
  if (pending) return pending

  const promise = (async (): Promise<ProjectLinkTargetKind> => {
    const segments = relativePath.split('/').filter(Boolean)
    const targetName = segments.pop()
    if (!targetName) return 'missing'
    try {
      const listing = await window.electronAPI.listProjectDirectoryFiles(projectPath, segments.length > 0 ? segments.join('/') : null)
      const normalizedName = targetName.toLowerCase()
      const node = listing.nodes.find((item) => item.name.toLowerCase() === normalizedName)
      if (!node) return 'missing'
      return node.kind === 'directory' ? 'directory' : 'file'
    } catch {
      return 'missing'
    }
  })()

  projectLinkKindPending.set(key, promise)
  try {
    const kind = await promise
    rememberProjectLinkKind(key, kind)
    return kind
  } finally {
    projectLinkKindPending.delete(key)
  }
}

function useProjectLinkTargetKind(projectPath: string, relativePath: string | null): ProjectLinkTargetKind | 'unknown' {
  const [kind, setKind] = useState<ProjectLinkTargetKind | 'unknown'>(() => (projectPath && relativePath ? (readCachedProjectLinkKind(projectLinkKindCacheKey(projectPath, relativePath)) ?? 'unknown') : 'unknown'))

  useEffect(() => {
    if (!projectPath || !relativePath) {
      setKind('unknown')
      return
    }
    let active = true
    void resolveProjectLinkTargetKind(projectPath, relativePath).then((next) => {
      if (active) setKind(next)
    })
    return () => {
      active = false
    }
  }, [projectPath, relativePath])

  return kind
}

/** 项目内链接图标：确认是文件夹就用 Folder，其余（文件/未解析到）沿用扩展名图标。 */
function ProjectLinkChipIcon({ projectPath, relativePath }: { projectPath: string; relativePath: string }) {
  const kind = useProjectLinkTargetKind(projectPath, relativePath)
  if (kind === 'directory') return <Folder className="code-markdown-link-chip-icon" aria-hidden="true" />
  return <FileIcon path={relativePath} className="code-markdown-link-chip-icon" />
}

export function createMarkdownComponents({
  activeRelativePath,
  activeInternalHref = null,
  enableMermaidInlineZoom = true,
  enableMarkdownSyntaxHighlight,
  lineOffset = 0,
  onCodeBlockExpand,
  onInternalLinkClick,
  onProjectFileLinkClick,
  onStructuredBlockClick,
  projectPath,
  themeMode,
}: CreateMarkdownComponentsOptions): Components {
  return {
    div: createStructuredBlockComponent('div', lineOffset, onStructuredBlockClick),
    h1: createHeadingComponentWithAnchor('h1', lineOffset),
    h2: createHeadingComponentWithAnchor('h2', lineOffset),
    h3: createHeadingComponentWithAnchor('h3', lineOffset),
    h4: createHeadingComponentWithAnchor('h4', lineOffset),
    h5: createHeadingComponentWithAnchor('h5', lineOffset),
    h6: createHeadingComponentWithAnchor('h6', lineOffset),
    p: createSourceTrackedBlockComponent('p', lineOffset),
    blockquote: createSourceTrackedBlockComponent('blockquote', lineOffset),
    ul: createSourceTrackedBlockComponent('ul', lineOffset),
    ol: createSourceTrackedBlockComponent('ol', lineOffset),
    li: createSourceTrackedBlockComponent('li', lineOffset),
    table: createStructuredBlockComponent('table', lineOffset, onStructuredBlockClick),
    thead: createSourceTrackedBlockComponent('thead', lineOffset),
    tbody: createSourceTrackedBlockComponent('tbody', lineOffset),
    tr: createSourceTrackedBlockComponent('tr', lineOffset),
    th: createSourceTrackedBlockComponent('th', lineOffset),
    td: createSourceTrackedBlockComponent('td', lineOffset),
    hr: createSourceTrackedBlockComponent('hr', lineOffset),
    pre({ children, node }) {
      const sourceLineProps = getSourceLineDataProps(node, lineOffset)
      const codeBlock = extractCodeBlockFromPreChildren(children)
      if (!codeBlock) {
        return <pre {...sourceLineProps}>{children}</pre>
      }

      return (
        <MarkdownCodeBlock
          codeText={codeBlock.codeText}
          language={codeBlock.language}
          projectPath={projectPath}
          themeMode={themeMode}
          enableSyntaxHighlight={enableMarkdownSyntaxHighlight}
          enableMermaidInlineZoom={enableMermaidInlineZoom}
          onCodeBlockExpand={onCodeBlockExpand}
          onStructuredBlockClick={onStructuredBlockClick}
          sourceLineProps={sourceLineProps}
        />
      )
    },
    img({ src, alt, node: _node, ...props }) {
      const rawSrc = typeof src === 'string' ? src : ''
      const resolvedSrc = resolveMarkdownImageSrc(rawSrc, projectPath, activeRelativePath)
      if (!resolvedSrc) {
        return null
      }
      return <AsyncMarkdownImage resolvedSrc={resolvedSrc} projectPath={projectPath} alt={alt || ''} props={props} />
    },
    a({ href, children, className, node: anchorNode, ...props }) {
      const linkMenu = useContext(MarkdownLinkMenuContext)
      let link = typeof href === 'string' ? href.trim() : ''
      // 存量嵌套链接（如 `[label]([p:1](transcript-ref://id))`）救援：提取内层 transcript-ref href，
      // 变体规则统一在 shared/markdownFileLinkRef。
      if (link && !isTranscriptReferenceHref(link)) {
        const nested = extractTranscriptRefHref(link)
        if (nested) link = nested
      }
      const internal = Boolean(link) && isTranscriptReferenceHref(link)
      const canConsumeInternal = internal && typeof onInternalLinkClick === 'function'
      let projectLink = onProjectFileLinkClick ? resolveProjectRelativeMarkdownLinkCandidates(link, activeRelativePath) : null
      // transformMarkdownUrl 会把项目内绝对路径转成 file:// URL，这里还原为项目相对后同样走引用跳转。
      if (onProjectFileLinkClick && !projectLink?.primary) {
        const absolutePath = localAbsolutePathFromFileUrl(link)
        const projectRelative = absolutePath ? resolveCandidateRelativePath(projectPath, absolutePath) : null
        if (projectRelative) projectLink = { primary: projectRelative, rootRelativeFallback: null }
      }
      const anchorText = extractHastText(anchorNode as HastElement | undefined) || extractPlainTextFromReactNode(children)
      const linkRef = projectLink?.primary ? parseMarkdownLinkRefLine(anchorText, link) : null
      // 项目链接可拖进右侧工作区：复用文件树的拖拽载荷与落点（目录补尾斜杠）。
      const projectLinkKind = useProjectLinkTargetKind(projectPath, projectLink?.primary ?? null)
      const external = Boolean(link) && shouldOpenInSystemBrowser(link)
      const internalLabelText = internal ? anchorText : ''
      const internalDisplay = internal ? buildInternalTranscriptRefDisplay(link, internalLabelText) : null
      const internalTarget = internal
        ? (() => {
            const parsedHref = parseProjectFileRefHref(link)
            if (parsedHref) return { relativePath: parsedHref.relativePath, line: parsedHref.line ?? undefined }
            const token = parseFileRefTextToken(anchorText)
            return token ? { relativePath: token.path, line: token.line ?? undefined } : null
          })()
        : null
      // 右键链接卡片目标：普通项目链接走 projectLink；转录引用胶囊回退到引用自身的 path:line。
      const menuTarget = projectLink?.primary ? { relativePath: projectLink.primary, rootRelativeFallback: projectLink.rootRelativeFallback, line: linkRef?.line } : internalTarget ? { relativePath: internalTarget.relativePath, rootRelativeFallback: null, line: internalTarget.line } : null
      const isAnchorLink = link.startsWith('#')
      const isNetworkLink = /^https?:/i.test(link)
      // 全站 md 预览统一成转录引用同款胶囊卡片；锚点与「文字里只有图片」的链接保持原样。
      const chipEnabled = internal || (Boolean(link) && !isAnchorLink && anchorText.trim().length > 0)
      const internalContent = internalDisplay ? (
        <>
          <FileIcon path={internalDisplay.iconPath} className="code-markdown-transcript-ref-icon" />
          <span className="code-markdown-transcript-ref-label">{internalDisplay.label}</span>
        </>
      ) : (
        children
      )
      const chipIcon = chipEnabled && projectLink?.primary ? <ProjectLinkChipIcon projectPath={projectPath} relativePath={projectLink.primary} /> : isNetworkLink ? <Globe className="code-markdown-link-chip-icon" aria-hidden="true" /> : <ExternalLink className="code-markdown-link-chip-icon" aria-hidden="true" />
      const linkContent =
        internal || !chipEnabled ? (
          internalContent
        ) : (
          <>
            {chipIcon}
            <span className="code-markdown-link-chip-label">{children}</span>
          </>
        )
      const chipTitle = internal ? internalDisplay?.title : projectLink?.primary ? `${projectLink.primary}${linkRef?.line ? `:${linkRef.line}` : ''}` : external ? link : undefined
      const resolvedClassName = [
        className,
        internal ? 'code-markdown-transcript-ref' : '',
        chipEnabled ? 'code-markdown-link-chip rounded-[8px] px-1.5 py-0.5 transition-all duration-150' : '',
        internal && activeInternalHref === link ? 'is-active bg-[color:var(--color-warning-background)] text-[color:var(--color-foreground)]' : '',
      ]
        .filter(Boolean)
        .join(' ')

      if (internal && !canConsumeInternal) {
        return (
          <span className={resolvedClassName || undefined} title={internalDisplay?.title ?? link}>
            {linkContent}
          </span>
        )
      }

      return (
        <a
          {...props}
          className={resolvedClassName || undefined}
          href={link || href}
          target={external ? '_blank' : props.target}
          rel={external ? 'noopener noreferrer' : props.rel}
          title={chipTitle ?? props.title}
          aria-label={internalDisplay?.title}
          draggable={Boolean(projectLink?.primary)}
          onDragStart={(event) => {
            props.onDragStart?.(event)
            if (event.defaultPrevented) return
            const primary = projectLink?.primary
            if (!primary) return
            // 子目录文档里写项目根相对路径时，primary 会拼到当前目录而失效；
            // 与左键点击一致，已解析到缺失时回退到钳制在项目根的路径。
            const dragTarget = projectLinkKind === 'missing' && projectLink?.rootRelativeFallback ? projectLink.rootRelativeFallback : primary
            const dragPath = projectLinkKind === 'directory' ? `${dragTarget}/` : dragTarget
            if (writeProjectPathsToDataTransfer(event.dataTransfer, [dragPath]) === 0) {
              event.preventDefault()
              return
            }
            if (linkRef?.line) writeProjectPathDragLine(event.dataTransfer, linkRef.line)
          }}
          onDragEnd={(event) => {
            props.onDragEnd?.(event)
            endProjectPathDrag()
          }}
          onContextMenu={(event) => {
            props.onContextMenu?.(event)
            if (event.defaultPrevented) return
            if (!menuTarget?.relativePath || !linkMenu) return
            event.preventDefault()
            linkMenu.open({
              x: event.clientX,
              y: event.clientY,
              relativePath: menuTarget.relativePath,
              rootRelativeFallback: menuTarget.rootRelativeFallback,
              line: menuTarget.line ?? undefined,
            })
          }}
          onClick={(event) => {
            props.onClick?.(event)
            if (event.defaultPrevented) return
            if (canConsumeInternal) {
              event.preventDefault()
              onInternalLinkClick(link)
              return
            }
            if (link.startsWith('#') && link.length > 1) {
              event.preventDefault()
              const container = event.currentTarget.closest<HTMLElement>(MARKDOWN_PREVIEW_SCROLL_ROOT_SELECTOR)
              if (container) scrollMarkdownPreviewToAnchor(container, link)
              return
            }
            if (projectLink?.primary) {
              event.preventDefault()
              onProjectFileLinkClick?.(projectLink.primary, projectLink.rootRelativeFallback, linkRef?.line ?? undefined)
              return
            }
            if (!external) return
            event.preventDefault()
            void window.electronAPI.openExternal(link)
          }}
        >
          {linkContent}
        </a>
      )
    },
    code({ className, children, node: _node, ...props }) {
      const mergedClassName = className ? `code-markdown-inline-code ${className}` : 'code-markdown-inline-code'
      return (
        <code className={mergedClassName} {...props}>
          {children}
        </code>
      )
    },
  }
}
