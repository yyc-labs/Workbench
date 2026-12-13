import { Check, Copy, ExternalLink, FileText, Folder, Globe, LoaderCircle, Maximize2 } from 'lucide-react'
import { type ComponentProps, createElement, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import type { PluggableList } from 'unified'
import { copyText, useFilePreview, useFilePreviewT } from '../host'
import { MARKDOWN_BASE_REMARK_PLUGINS } from './inlineSvg'
import { MermaidBlock } from './MermaidBlock'
import { extractHastText, MARKDOWN_PREVIEW_SCROLL_ROOT_SELECTOR, slugifyMarkdownHeading } from './shared'
import { createSourceTrackedBlockComponent, createStructuredBlockComponent, getSourceLineDataProps, type MarkdownStructuredBlockClickPayload, type SourceLineDataProps } from './structuredBlocks'
import { transformMarkdownUrl } from './urls'
import { MarkdownPreviewVisibilityProvider } from './visibility'
import 'katex/dist/katex.min.css'

/**
 * 共享 Markdown 渲染面（移植自桌面 `code.markdown.tsx` + `MarkdownPreviewSurface`）。
 *
 * 与桌面的差异只有「宿主能力」这一层：
 * - 语法高亮改由宿主注入（桌面是 react-syntax-highlighter，手机是 prismjs），共享层不绑定高亮库；
 * - 项目内图片走宿主 `resolveAssetUrl`（桌面是 `yyc-file://`，手机是 Blob/base64）；
 * - 代码块「放大查看」与结构化块点击是可选能力，宿主不提供就不渲染入口。
 *
 * 图表栈（Mermaid、box 表格、box/流程图、架构图、内联 SVG）按桌面原样带过来：
 * 同一份文档在桌面和手机上走的是同一套解析器，修一处两边一起生效。
 */

const REMARK_PLUGINS = [...MARKDOWN_BASE_REMARK_PLUGINS, remarkMath]
const REHYPE_PLUGINS: PluggableList = [rehypeKatex]

const MARKDOWN_SVG_RENDER_MAX_CHARS = 40_000
const CODE_BLOCK_HIGHLIGHT_CHAR_LIMIT = 40_000
const CODE_BLOCK_HIGHLIGHT_LINE_LIMIT = 700

export type MarkdownCodeBlockExpandPayload = { codeText: string; language: string }

export type MarkdownViewProps = {
  text: string
  /** 当前文件的项目内相对路径：解析 Markdown 里的相对图片/链接。 */
  sourcePath?: string | null
  /** 追加在滚动容器上的类名。 */
  className?: string
  /** 点击代码块「放大」时的出口；不提供则不显示按钮。 */
  onCodeBlockExpand?: (payload: MarkdownCodeBlockExpandPayload) => void
  /** 点击结构化块（表格/流程图/架构图）时的出口。 */
  onStructuredBlockClick?: (payload: MarkdownStructuredBlockClickPayload) => void
  /** Mermaid 深浅色（跟随预览面板，而不是宿主的全局 theme）。 */
  themeMode?: 'light' | 'dark'
}

function normalizeSyntaxLanguage(value: string | null | undefined): string {
  const normalized = (value ?? '').trim().toLowerCase()
  if (!normalized) return 'text'
  const alias: Record<string, string> = { js: 'javascript', ts: 'typescript', sh: 'bash', shell: 'bash', ps1: 'powershell', yml: 'yaml', md: 'markdown', py: 'python' }
  return alias[normalized] ?? normalized
}

function extractCodeLanguage(className?: string): string | null {
  const match = /language-([A-Za-z0-9_+-]+)/.exec(className ?? '')
  return match ? normalizeSyntaxLanguage(match[1]) : null
}

function plainTextOf(node: ReactNode): string {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(plainTextOf).join('')
  const props = (node as { props?: { children?: ReactNode } }).props
  return props ? plainTextOf(props.children) : ''
}

function extractCodeBlock(children: ReactNode): { codeText: string; language: string } | null {
  const onlyChild = Array.isArray(children) ? children[0] : children
  if (!onlyChild || typeof onlyChild !== 'object') return null
  const element = onlyChild as { type?: unknown; props?: { className?: string; children?: ReactNode; node?: { tagName?: string } } }
  // 围栏代码的 <code> 会被换成自定义组件，所以 `type === 'code'` 这条判断失效；
  // 以 react-markdown 透传的 hast 节点（props.node.tagName）为准才稳。
  const isCodeElement = element.type === 'code' || element.props?.node?.tagName === 'code'
  if (!element.props || !isCodeElement) return null
  // react-markdown 会给围栏代码尾部补一个换行，复制时需要去掉。
  return { codeText: plainTextOf(element.props.children).replace(/\n$/, ''), language: extractCodeLanguage(element.props.className) ?? 'text' }
}

function canHighlight(codeText: string): boolean {
  return codeText.length <= CODE_BLOCK_HIGHLIGHT_CHAR_LIMIT && codeText.split('\n').length <= CODE_BLOCK_HIGHLIGHT_LINE_LIMIT
}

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

type CodeBlockProps = {
  codeText: string
  language: string
  sourceLineProps?: SourceLineDataProps
  onExpand?: (payload: MarkdownCodeBlockExpandPayload) => void
  /** 额外说明（例如「SVG 无法渲染，已按源码显示」）。 */
  note?: string
  onToggleSource?: () => void
  toggleLabel?: string
}

/** 围栏代码块：语言标签 + 复制 + 宿主语法高亮；代码块自己横向滚动，不撑破窄屏。 */
export function MarkdownCodeBlock({ codeText, language, sourceLineProps, onExpand, note, onToggleSource, toggleLabel }: CodeBlockProps) {
  const services = useFilePreview()
  const t = useFilePreviewT()
  const [copyStatus, setCopyStatus] = useState<'idle' | 'success' | 'error'>('idle')

  useEffect(() => {
    if (copyStatus === 'idle') return
    const timer = window.setTimeout(() => setCopyStatus('idle'), 1500)
    return () => window.clearTimeout(timer)
  }, [copyStatus])

  const highlighted = useMemo(() => {
    if (!services.highlightCode || language === 'text' || !canHighlight(codeText)) return null
    try {
      return services.highlightCode(codeText, language)
    } catch {
      return null
    }
  }, [codeText, language, services])

  const copyLabel = copyStatus === 'success' ? t('codeMarkdown.copied') : copyStatus === 'error' ? t('codeMarkdown.copyFailed') : t('codeMarkdown.copy')
  const copy = useCallback(() => {
    void copyText(services, codeText).then((ok) => setCopyStatus(ok ? 'success' : 'error'))
  }, [codeText, services])

  return (
    <div className="code-markdown-syntax-wrap" {...sourceLineProps}>
      <div className="code-markdown-code-toolbar">
        <span className="code-markdown-code-language">{language}</span>
        {note ? <span className="code-markdown-code-note">{note}</span> : null}
        <div className="code-markdown-code-actions">
          {onToggleSource && toggleLabel ? (
            <button type="button" className="code-markdown-code-action-btn" onClick={onToggleSource}>
              {toggleLabel}
            </button>
          ) : null}
          {onExpand ? (
            <button type="button" className="code-markdown-code-action-btn" onClick={() => onExpand({ codeText, language })} title={t('codeMarkdown.expand')} aria-label={t('codeMarkdown.expand')}>
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button type="button" className={`code-markdown-copy-btn ${copyStatus === 'success' ? 'is-success' : copyStatus === 'error' ? 'is-error' : ''}`} onClick={copy} title={copyLabel}>
            {copyStatus === 'success' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copyLabel}</span>
          </button>
        </div>
      </div>
      {highlighted ? (
        <pre className="code-markdown-plain-block code-markdown-highlighted">
          {/* biome-ignore lint/security/noDangerouslySetInnerHtml: 高亮的 HTML 来自宿主注入的 highlighter，它先把原文转义再加 token span */}
          <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: highlighted }} />
        </pre>
      ) : (
        <pre className="code-markdown-plain-block">
          <code className={`language-${language}`}>{codeText}</code>
        </pre>
      )}
    </div>
  )
}

/** ```svg 围栏：默认可渲染时出画面，按钮在「渲染 ⇄ 源码」间切换。 */
function SvgCodeBlock({ codeText, language, sourceLineProps }: { codeText: string; language: string; sourceLineProps?: SourceLineDataProps }) {
  const t = useFilePreviewT()
  const canRender = useMemo(() => isRenderableSvgSource(codeText), [codeText])
  const [showSource, setShowSource] = useState(!canRender)
  const svgDataUrl = useMemo(() => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(codeText)}`, [codeText])

  if (!canRender || showSource) {
    return (
      <MarkdownCodeBlock
        codeText={codeText}
        language={language}
        sourceLineProps={sourceLineProps}
        note={canRender ? t('codeMarkdown.svgToggleHint') : t('codeMarkdown.svgRenderFailedFallback')}
        onToggleSource={canRender ? () => setShowSource(false) : undefined}
        toggleLabel={canRender ? t('filePreview.markdownPreview') : undefined}
      />
    )
  }

  return (
    <div className="code-markdown-syntax-wrap code-markdown-svg-block" {...sourceLineProps}>
      <div className="code-markdown-code-toolbar">
        <span className="code-markdown-code-language">SVG</span>
        <div className="code-markdown-code-actions">
          <button type="button" className="code-markdown-code-action-btn" onClick={() => setShowSource(true)}>
            {t('filePreview.markdownSource')}
          </button>
        </div>
      </div>
      <div className="code-markdown-svg-block-body">
        <img src={svgDataUrl} alt="SVG" draggable={false} />
      </div>
    </div>
  )
}

function dirnameOf(pathValue: string): string {
  const index = pathValue.lastIndexOf('/')
  return index < 0 ? '' : pathValue.slice(0, index)
}

/** 相对路径规范化：折叠 `.`/`..`；越出项目根时退回「项目根相对」解释（AI 文档常写过头的 `../`）。 */
function resolveRelativePath(rawValue: string, sourcePath: string | null | undefined): string | null {
  const trimmed = rawValue.trim().split(/[?#]/, 1)[0]?.replace(/\\/g, '/') ?? ''
  if (!trimmed) return null
  let decoded = trimmed
  try {
    decoded = decodeURIComponent(trimmed)
  } catch {
    decoded = trimmed
  }
  const primary: string[] = sourcePath ? dirnameOf(sourcePath).split('/').filter(Boolean) : []
  const rootRelative: string[] = []
  let primaryValid = true
  for (const segment of decoded.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (primary.length === 0) primaryValid = false
      else primary.pop()
      rootRelative.pop()
      continue
    }
    primary.push(segment)
    rootRelative.push(segment)
  }
  const fromActiveFile = primaryValid ? primary.join('/') : ''
  if (fromActiveFile) return fromActiveFile
  return rootRelative.join('/') || null
}

const DIRECT_SRC_PATTERN = /^(?:https?:|data:|blob:)/i
const ABSOLUTE_PATH_PATTERN = /^(?:\/|[A-Za-z]:[\\/]|file:)/i

/** 项目内图片：宿主给了 `resolveAssetUrl` 才真正取字节，否则显示占位而不是破图。 */
function MarkdownImage({ rawSrc, alt, sourcePath }: { rawSrc: string; alt: string; sourcePath?: string | null }) {
  const services = useFilePreview()
  const t = useFilePreviewT()
  const isDirect = DIRECT_SRC_PATTERN.test(rawSrc)
  const [resolved, setResolved] = useState<string | null>(isDirect ? rawSrc : null)
  const [failed, setFailed] = useState(false)
  const relativePath = useMemo(() => (isDirect || ABSOLUTE_PATH_PATTERN.test(rawSrc) ? null : resolveRelativePath(rawSrc, sourcePath)), [isDirect, rawSrc, sourcePath])

  useEffect(() => {
    if (!relativePath) return
    if (!services.resolveAssetUrl) {
      setFailed(true)
      return
    }
    let active = true
    void services
      .resolveAssetUrl(relativePath)
      .then((url) => {
        if (!active) return
        if (url) setResolved(url)
        else setFailed(true)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [relativePath, services])

  if (failed) return <span className="code-markdown-image-placeholder">{t('filePreview.imagePending')}</span>
  if (!resolved) {
    return (
      <span className="code-markdown-image-placeholder" aria-busy>
        <LoaderCircle className="h-4 w-4 animate-spin" />
      </span>
    )
  }
  return <img src={resolved} alt={alt} draggable={false} className="code-markdown-image" />
}

type HeadingTagName = 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'

function createHeadingComponent<TagName extends HeadingTagName>(tagName: TagName) {
  return function AnchorHeading({ node, ...props }: JSX.IntrinsicElements[TagName] & ExtraProps) {
    const anchorId = slugifyMarkdownHeading(extractHastText(node))
    return createElement(tagName, { ...props, id: anchorId || props.id, ...getSourceLineDataProps(node, 0) }, props.children)
  } as NonNullable<Components[TagName]>
}

type ComponentsOptions = {
  sourcePath?: string | null
  themeMode: 'light' | 'dark'
  onCodeBlockExpand?: (payload: MarkdownCodeBlockExpandPayload) => void
  onStructuredBlockClick?: (payload: MarkdownStructuredBlockClickPayload) => void
}

/** 组件表：结构化块 / 标题锚点 / 围栏代码 / 项目内图片 / 链接都走共享实现。 */
export function createMarkdownComponents({ sourcePath, themeMode, onCodeBlockExpand, onStructuredBlockClick }: ComponentsOptions): Components {
  const renderPre = ({ children, node }: ComponentProps<'pre'> & ExtraProps) => {
    const sourceLineProps = getSourceLineDataProps(node, 0)
    const block = extractCodeBlock(children)
    if (!block) return <pre {...sourceLineProps}>{children}</pre>
    if (block.language === 'mermaid') {
      return <MermaidBlock codeText={block.codeText} enableInlineZoom={false} onStructuredBlockClick={onStructuredBlockClick} sourceLineProps={sourceLineProps} themeMode={themeMode} />
    }
    if (block.language === 'svg') return <SvgCodeBlock codeText={block.codeText} language={block.language} sourceLineProps={sourceLineProps} />
    return <MarkdownCodeBlock codeText={block.codeText} language={block.language} sourceLineProps={sourceLineProps} onExpand={onCodeBlockExpand} />
  }

  const table = createStructuredBlockComponent('table', 0, onStructuredBlockClick)

  return {
    div: createStructuredBlockComponent('div', 0, onStructuredBlockClick),
    // 宽表格在自己的容器里横向滚动，手机上不撑破页面。
    table({ node, ...props }) {
      return <div className="code-markdown-table-scroll">{createElement(table, { node, ...props })}</div>
    },
    h1: createHeadingComponent('h1'),
    h2: createHeadingComponent('h2'),
    h3: createHeadingComponent('h3'),
    h4: createHeadingComponent('h4'),
    h5: createHeadingComponent('h5'),
    h6: createHeadingComponent('h6'),
    p: createSourceTrackedBlockComponent('p', 0),
    blockquote: createSourceTrackedBlockComponent('blockquote', 0),
    ul: createSourceTrackedBlockComponent('ul', 0),
    ol: createSourceTrackedBlockComponent('ol', 0),
    li: createSourceTrackedBlockComponent('li', 0),
    thead: createSourceTrackedBlockComponent('thead', 0),
    tbody: createSourceTrackedBlockComponent('tbody', 0),
    tr: createSourceTrackedBlockComponent('tr', 0),
    th: createSourceTrackedBlockComponent('th', 0),
    td: createSourceTrackedBlockComponent('td', 0),
    hr: createSourceTrackedBlockComponent('hr', 0),
    pre: renderPre,
    img({ src, alt }) {
      const rawSrc = typeof src === 'string' ? src : ''
      if (!rawSrc) return null
      return <MarkdownImage rawSrc={rawSrc} alt={alt ?? ''} sourcePath={sourcePath} />
    },
    a({ href, children, ...props }) {
      const link = typeof href === 'string' ? href.trim() : ''
      const external = /^(?:https?:|mailto:)/i.test(link)
      return (
        <a {...props} href={link || href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}>
          {children}
        </a>
      )
    },
    code({ className, children, ...props }) {
      return (
        <code className={className ? `code-markdown-inline-code ${className}` : 'code-markdown-inline-code'} {...props}>
          {children}
        </code>
      )
    },
  }
}

/**
 * 文档级 Markdown 渲染入口。
 *
 * 链接点击由外层容器做事件代理（`data-md-link`），避免在组件表里拿不到宿主服务：
 * 这里只负责渲染，跳转决定权留给使用方。
 */
export function MarkdownView({ text, sourcePath, className, onCodeBlockExpand, onStructuredBlockClick, themeMode = 'light' }: MarkdownViewProps) {
  const services = useFilePreview()
  const components = useMemo(() => {
    const base = createMarkdownComponents({ sourcePath, themeMode, onCodeBlockExpand, onStructuredBlockClick })
    return {
      ...base,
      a({ href, children, ...props }: ComponentProps<'a'> & ExtraProps) {
        const link = typeof href === 'string' ? href.trim() : ''
        const external = /^(?:https?:|mailto:|tel:|file:)/i.test(link)
        const network = /^https?:/i.test(link)
        const inProject = Boolean(link) && !external && !link.startsWith('#')
        const absoluteFileLink = /^file:/i.test(link) || /^(?:\/|[A-Za-z]:[\\/])/.test(link)
        // 共享层拿不到项目目录信息：以 `/` 结尾的相对链接按文件夹处理，其余保持文件图标。
        const folderLink = !network && !link.startsWith('#') && (link.split(/[?#]/, 1)[0] ?? '').endsWith('/')
        // 与桌面 md 预览一致：链接统一渲染成转录引用同款胶囊；锚点与纯图片链接保持原样。
        const chipEnabled = Boolean(link) && !link.startsWith('#') && plainTextOf(children).trim().length > 0
        const chipIcon = network ? (
          <Globe className="code-markdown-link-chip-icon" aria-hidden="true" />
        ) : folderLink ? (
          <Folder className="code-markdown-link-chip-icon" aria-hidden="true" />
        ) : inProject || absoluteFileLink ? (
          <FileText className="code-markdown-link-chip-icon" aria-hidden="true" />
        ) : (
          <ExternalLink className="code-markdown-link-chip-icon" aria-hidden="true" />
        )
        return (
          <a
            {...props}
            className={[props.className, chipEnabled ? 'code-markdown-link-chip rounded-[8px] px-1.5 py-0.5 transition-all duration-150' : ''].filter(Boolean).join(' ') || undefined}
            href={link || href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
            title={chipEnabled && external ? link : props.title}
            data-md-link={inProject ? 'project' : external ? 'external' : undefined}
            onClick={(event) => {
              props.onClick?.(event)
              if (event.defaultPrevented || !link) return
              if (link.startsWith('#') && link.length > 1) {
                const container = event.currentTarget.closest<HTMLElement>(MARKDOWN_PREVIEW_SCROLL_ROOT_SELECTOR)
                const target = container?.querySelector(`[id="${CSS.escape(link.slice(1))}"]`)
                if (target) {
                  event.preventDefault()
                  target.scrollIntoView({ block: 'start' })
                }
                return
              }
              const relative = inProject ? resolveRelativePath(link, sourcePath) : null
              if (relative && services.onOpenFile) {
                event.preventDefault()
                services.onOpenFile(relative)
                return
              }
              if (external && services.onOpenExternal) {
                event.preventDefault()
                services.onOpenExternal(link)
              }
            }}
          >
            {chipEnabled ? (
              <>
                {chipIcon}
                <span className="code-markdown-link-chip-label">{children}</span>
              </>
            ) : (
              children
            )}
          </a>
        )
      },
    } satisfies Components
  }, [onCodeBlockExpand, onStructuredBlockClick, services, sourcePath, themeMode])

  return (
    <div className={className ? `code-markdown-preview-scroll-root ${className}` : 'code-markdown-preview-scroll-root'}>
      <div className="code-markdown-content">
        <MarkdownPreviewVisibilityProvider>
          <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={components} urlTransform={transformMarkdownUrl}>
            {text}
          </ReactMarkdown>
        </MarkdownPreviewVisibilityProvider>
      </div>
    </div>
  )
}
