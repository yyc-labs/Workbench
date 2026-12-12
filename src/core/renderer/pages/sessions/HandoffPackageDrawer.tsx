import { ArrowUpLeft, Package, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ReactMarkdown from 'react-markdown'
import { useProjectSidebar } from '../../components/project-sidebar/useProjectSidebar'
import { Tooltip } from '../../components/ui/tooltip'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n } from '../../i18n'
import { middleTruncatePath } from '../../lib/projectDisplay'
import { createMarkdownComponents } from '../code/code.markdown'
import { MARKDOWN_BASE_REMARK_PLUGINS } from '../code/code.markdownInlineSvg'
import { transformMarkdownUrl } from '../code/code.markdownUrls'

type PackageState = 'loading' | 'ready' | 'not-found' | 'error'
type PackageView = 'rendered' | 'source'

/** 抽屉默认宽度：包正文是 8KB 摘要，两栏阅读够用又不至于压死会话区。 */
const DRAWER_DEFAULT_WIDTH = 640

/** 来源智能体只有查到转交记录时才有；正文 chip 单凭包文件名也能打开，此时副标题留空。 */
export type HandoffPackageDrawerTarget = { dispatchId: string; sourceAgent?: string }

function PackageMarkdown({ content, projectPath }: { content: string; projectPath: string }) {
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

export function HandoffPackageDrawer({ target, projectPath, onOpenSourceSession, onClose }: { target: HandoffPackageDrawerTarget | null; projectPath: string; onOpenSourceSession?: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const [mounted, setMounted] = useState(false)
  // 关闭动画期间 target 已经变 null，头部还得显示上一次的内容，否则抽屉会在淡出时突然空掉。
  const [shown, setShown] = useState<HandoffPackageDrawerTarget | null>(target)
  const [visible, setVisible] = useState(false)
  const [state, setState] = useState<PackageState>('loading')
  const [view, setView] = useState<PackageView>('rendered')
  const [content, setContent] = useState('')
  const [packagePath, setPackagePath] = useState('')
  const [readError, setReadError] = useState('')
  const asideRef = useRef<HTMLElement | null>(null)
  const { width: storedWidth, isResizing, startResize } = useProjectSidebar({ pane: 'handoff-package', side: 'right', gestureToggle: false, defaultWidth: DRAWER_DEFAULT_WIDTH, minWidth: 380, maxWidth: 1240, minRestWidth: 420 })

  useEffect(() => {
    if (!target) {
      setVisible(false)
      const timer = setTimeout(() => {
        setMounted(false)
        setShown(null)
      }, 220)
      return () => clearTimeout(timer)
    }
    setShown(target)
    setMounted(true)
    setState('loading')
    setView('rendered')
    const raf = requestAnimationFrame(() => setVisible(true))
    return () => cancelAnimationFrame(raf)
  }, [target])

  useEffect(() => {
    if (!target) return
    let cancelled = false
    void (async () => {
      try {
        const result = await window.electronAPI.readAgentHistoryHandoffPackage({ id: target.dispatchId })
        if (cancelled) return
        if (result.ok) {
          setContent(result.content)
          setPackagePath(result.path)
          setState('ready')
          return
        }
        setState(result.reason === 'FILE_NOT_FOUND' ? 'not-found' : 'error')
        setReadError(result.reason)
      } catch (error) {
        if (cancelled) return
        setState('error')
        setReadError(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [target])

  useEffect(() => {
    if (!target) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [target, onClose])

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

  return createPortal(
    <div className="fixed inset-0 overflow-hidden" style={{ zIndex: 1150 }}>
      <button type="button" aria-label={t('common.close')} className={`absolute inset-0 bg-[color:var(--color-background-sunken)]/54 backdrop-blur-[5px] transition-opacity duration-200 ${visible ? 'opacity-100' : 'opacity-0'}`} onClick={onClose} />
      <aside
        ref={asideRef}
        className={`absolute inset-y-3 right-3 flex flex-col overflow-hidden rounded-[26px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[0_28px_84px_rgba(15,15,20,0.34)] backdrop-blur-[26px] transition-[transform,opacity] duration-200 ease-out will-change-transform max-[920px]:left-3 max-[920px]:right-3 max-[920px]:w-auto ${
          visible ? 'translate-x-0 opacity-100' : 'translate-x-[32px] opacity-0'
        }`}
        style={{ width: `${storedWidth ?? DRAWER_DEFAULT_WIDTH}px`, transition: isResizing ? 'none' : undefined }}
      >
        {/* 拖宽把手贴在左边缘：与左栏同一套长按手感，宽度写进 localStorage 记住。 */}
        <div className="group/resize absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize max-[920px]:hidden" onPointerDown={handleResizeStart}>
          <div className={`absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 rounded-full transition-colors ${isResizing ? 'bg-[color:var(--color-primary)]/35' : 'bg-transparent group-hover/resize:bg-[color:var(--color-primary)]/20'}`} />
        </div>
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-[color:var(--color-border)]/70 px-5 py-3.5">
          <div className="min-w-0">
            <p className="flex min-w-0 items-center gap-1.5">
              <Package className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              <Tooltip content={packagePath || shown.dispatchId} side="bottom" className="min-w-0">
                <span className="block truncate text-sm font-semibold text-[color:var(--color-foreground)]">{packagePath ? middleTruncatePath(packagePath) : shown.dispatchId}</span>
              </Tooltip>
            </p>
            {shown.sourceAgent && <p className="mt-0.5 text-[11px] text-[color:var(--color-muted-foreground)]">{t('agentHistory.handoffPackageSubtitle', { agent: shown.sourceAgent })}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenSourceSession && (
              <Tooltip content={t('agentHistory.handoffRecords.openSource')} side="bottom">
                <button type="button" className="quiet-control flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]" onClick={onOpenSourceSession}>
                  <ArrowUpLeft className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
            <div className="flex items-center rounded-full bg-[color:var(--color-background-sunken)] p-0.5 text-[11px]">
              {(['rendered', 'source'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setView(mode)}
                  className={`rounded-full px-2.5 py-1 transition-colors ${view === mode ? 'bg-[color:var(--color-card)] font-medium text-[color:var(--color-foreground)] shadow-sm' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
                >
                  {t(mode === 'rendered' ? 'agentHistory.packageTabRendered' : 'agentHistory.packageTabSource')}
                </button>
              ))}
            </div>
            <button type="button" className="quiet-control flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 text-[color:var(--color-muted-foreground)]" onClick={onClose} title={t('common.close')}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {state === 'loading' && <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.packageLoading')}</p>}
          {state === 'not-found' && <p className="flex h-full items-center justify-center px-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{t('agentHistory.packageNotFound')}</p>}
          {state === 'error' && <p className="flex h-full items-center justify-center px-6 text-center text-xs text-[color:var(--color-muted-foreground)]">{readError || t('agentHistory.packageError')}</p>}
          {state === 'ready' &&
            (view === 'rendered' ? (
              <article className="code-markdown-content text-[13px] leading-7 text-[color:var(--color-foreground)]">
                <PackageMarkdown content={content} projectPath={projectPath} />
              </article>
            ) : (
              <pre className="whitespace-pre-wrap break-words rounded-[16px] border border-[color:var(--color-border)]/70 bg-[color:var(--color-background-sunken)]/60 px-4 py-3 font-mono text-[12px] leading-6 text-[color:var(--color-foreground)]">{content}</pre>
            ))}
        </div>
      </aside>
    </div>,
    document.body,
  )
}
