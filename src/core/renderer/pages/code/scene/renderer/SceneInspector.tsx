import { ExternalLink, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown from 'react-markdown'
import { useProjectSidebar } from '../../../../components/project-sidebar/useProjectSidebar'
import { useEffectiveTheme } from '../../../../hooks/useEffectiveTheme'
import { useI18n } from '../../../../i18n'
import { middleTruncatePath } from '../../../../lib/projectDisplay'
import { createMarkdownComponents } from '../../code.markdown'
import { MARKDOWN_BASE_REMARK_PLUGINS } from '../../code.markdownInlineSvg'
import { transformMarkdownUrl } from '../../code.markdownUrls'

/**
 * open-inspector 的右侧详情抽屉：场景图只放「一眼看懂」的信息，展开说明交给独立文档，
 * 这样 Agent 改说明文案不会牵动 SVG 布局。宽度沿用可拖拽 + 本地记住的抽屉约定。
 */

export type SceneInspectorTarget = {
  title?: string | null
  /** 相对场景文件的文档引用（解析后为项目内路径）。 */
  document?: string | null
  /** 无文档时的内联说明（Markdown 文本）。 */
  text?: string | null
}

type InspectorState = 'loading' | 'ready' | 'missing' | 'error'

const DRAWER_DEFAULT_WIDTH = 520
const MARKDOWN_PATTERN = /\.(md|mdx)$/i

function InspectorMarkdown({ content, projectPath }: { content: string; projectPath: string }) {
  const effectiveTheme = useEffectiveTheme()
  const components = useMemo(
    () =>
      createMarkdownComponents({
        activeRelativePath: null,
        activeInternalHref: null,
        enableMarkdownSyntaxHighlight: true,
        projectPath,
        themeMode: effectiveTheme,
      }),
    [effectiveTheme, projectPath],
  )
  return (
    <ReactMarkdown remarkPlugins={MARKDOWN_BASE_REMARK_PLUGINS} components={components} urlTransform={transformMarkdownUrl}>
      {content}
    </ReactMarkdown>
  )
}

export function SceneInspector({ target, projectPath, onOpenDocument, onClose, reloadKey = 0 }: { target: SceneInspectorTarget | null; projectPath: string; onOpenDocument?: (relativePath: string) => void; onClose: () => void /** 外部改动当前文档时递增，用来就地刷新。 */; reloadKey?: number }) {
  const { t } = useI18n()
  const [mounted, setMounted] = useState(false)
  // 关闭动画期间 target 已变 null，头部仍需显示上一次内容，否则抽屉会在淡出时突然空掉。
  const [shown, setShown] = useState<SceneInspectorTarget | null>(target)
  const [visible, setVisible] = useState(false)
  const [state, setState] = useState<InspectorState>('loading')
  const [content, setContent] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  /** 已显示内容属于哪个文档：换文档要重新出加载态，同文档刷新则原地替换。 */
  const shownDocRef = useRef<{ path: string; content: string } | null>(null)
  const asideRef = useRef<HTMLElement | null>(null)
  const { width: storedWidth, isResizing, startResize } = useProjectSidebar({ pane: 'yscene-inspector', side: 'right', gestureToggle: false, defaultWidth: DRAWER_DEFAULT_WIDTH, minWidth: 340, maxWidth: 1100, minRestWidth: 420 })

  useEffect(() => {
    if (!target) {
      setVisible(false)
      const timer = window.setTimeout(() => {
        setMounted(false)
        setShown(null)
      }, 200)
      return () => window.clearTimeout(timer)
    }
    setShown(target)
    setMounted(true)
    const raf = requestAnimationFrame(() => setVisible(true))
    return () => cancelAnimationFrame(raf)
  }, [target])

  const documentPath = target?.document ?? null
  const inlineText = target?.text ?? null

  useEffect(() => {
    if (!target) return undefined
    if (!documentPath) {
      shownDocRef.current = null
      setState('ready')
      setContent(inlineText ?? '')
      return undefined
    }
    let cancelled = false
    // 外部改动就地刷新：已有内容时保持原样，别整块闪回加载态。
    if (shownDocRef.current?.path !== documentPath) setState('loading')
    void (async () => {
      try {
        const result = await window.electronAPI.readProjectFile(projectPath, documentPath)
        if (cancelled) return
        setState('ready')
        shownDocRef.current = { path: documentPath, content: result.content }
        setContent(result.content)
      } catch (error) {
        if (cancelled) return
        const message = error instanceof Error ? error.message : String(error)
        setErrorMessage(message)
        setState(/ENOENT|no such file/i.test(message) ? 'missing' : 'error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [documentPath, inlineText, projectPath, reloadKey, target])

  useEffect(() => {
    if (!target) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose, target])

  const handleResizeStart = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      startResize(event, {
        measure: () => asideRef.current?.offsetWidth ?? 0,
        apply: (widthPx) => {
          if (asideRef.current) asideRef.current.style.width = `${widthPx}px`
        },
      })
    },
    [startResize],
  )

  if (!mounted || !shown) return null

  // 内联 payload.text 也按 Markdown 渲染（Agent 写的是说明文字），非 md 文档才走纯文本。
  const isMarkdown = documentPath ? MARKDOWN_PATTERN.test(documentPath) : true
  const heading = shown.title || (documentPath ? documentPath.split('/').pop() : null) || t('codeWorkspace.scene.inspectorFallbackTitle')

  return createPortal(
    <div className="fixed inset-0 overflow-hidden" style={{ zIndex: 10600 }}>
      <button type="button" aria-label={t('common.close')} className={`absolute inset-0 bg-[color:var(--color-background-sunken)]/54 backdrop-blur-[5px] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`} onClick={onClose} />
      <aside
        ref={asideRef}
        className={`absolute inset-y-3 right-3 flex flex-col overflow-hidden rounded-[26px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[0_28px_84px_rgba(15,15,20,0.34)] backdrop-blur-[26px] transition-[transform,opacity] duration-200 ease-out will-change-transform max-[900px]:left-3 max-[900px]:right-3 max-[900px]:w-auto ${visible ? 'translate-x-0 opacity-100' : 'translate-x-[32px] opacity-0'}`}
        style={{ width: `${storedWidth ?? DRAWER_DEFAULT_WIDTH}px`, transition: isResizing ? 'none' : undefined }}
      >
        <div className="group/resize absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize max-[900px]:hidden" onPointerDown={handleResizeStart}>
          <div className={`absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 rounded-full transition-colors ${isResizing ? 'bg-[color:var(--color-primary)]/35' : 'bg-transparent group-hover/resize:bg-[color:var(--color-primary)]/20'}`} />
        </div>
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[color:var(--color-border)]/70 px-5 py-3.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[color:var(--color-foreground)]">{heading}</p>
            {documentPath && <p className="mt-0.5 truncate text-[11px] text-[color:var(--color-muted-foreground)]">{middleTruncatePath(documentPath)}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {documentPath && onOpenDocument && (
              <button type="button" className="quiet-control flex h-8 items-center gap-1.5 rounded-full border-0 px-2.5 text-[11px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={() => onOpenDocument(documentPath)}>
                <ExternalLink className="h-3.5 w-3.5" />
                {t('codeWorkspace.scene.inspectorOpenSource')}
              </button>
            )}
            <button type="button" className="quiet-control flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 text-[color:var(--color-muted-foreground)]" onClick={onClose} title={t('common.close')}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {state === 'loading' && <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>}
          {state === 'missing' && <p className="flex h-full items-center justify-center px-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.scene.inspectorMissing')}</p>}
          {state === 'error' && <p className="flex h-full items-center justify-center px-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{errorMessage || t('codeWorkspace.scene.inspectorError')}</p>}
          {state === 'ready' &&
            (isMarkdown ? (
              <article className="code-markdown-content text-[13px] leading-7 text-[color:var(--color-foreground)]">
                <InspectorMarkdown content={content} projectPath={projectPath} />
              </article>
            ) : (
              <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-6 text-[color:var(--color-foreground)]">{content}</pre>
            ))}
        </div>
      </aside>
    </div>,
    document.body,
  )
}
