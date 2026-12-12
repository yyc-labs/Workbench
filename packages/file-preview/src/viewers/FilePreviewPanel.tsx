import { ChevronLeft, Copy, LoaderCircle, WrapText } from 'lucide-react'
import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { normalizePreviewFontSize, PREVIEW_FONT_SIZE_DEFAULT, previewFontScale } from '../fontSize'
import { copyText, useFilePreview, useFilePreviewT } from '../host'
import { MarkdownView } from '../markdown/MarkdownView'
import type { PreviewFile } from '../types'
import { CodeView } from './CodeView'
import { CsvView } from './CsvView'
import { ImageView } from './ImageView'
import { PdfView } from './PdfView'
import { resolveViewer } from './registry'
import { rawPreviewFontScale, usePinchFontSize } from './usePinchFontSize'

/**
 * 文件预览面板：头部（文件名/路径/动作）+ 唯一滚动正文。
 *
 * 布局只依赖 `.fpv-*` 类名，宿主自己决定「它是整页、抽屉还是全屏 sheet」——
 * 手机端把它放进固定定位的浮层，桌面以后如果要复用它，可以放进右栏。
 */
/** 宿主拿到的 Markdown 上下文：正文 + 唯一滚动容器，目录之类的浮层由宿主自己渲染。 */
export type FilePreviewMarkdownContext = {
  isMarkdown: boolean
  markdownMode: 'preview' | 'source'
  text: string
  /** 正文是否已全部加载（还有「加载更多」时为 false）。 */
  complete: boolean
  /** `.fpv-body`。 */
  scrollRef: RefObject<HTMLDivElement | null>
  /** 目录跳转依赖渲染出来的标题，宿主可以据此把源码态切回预览态。 */
  setMarkdownMode: (mode: 'preview' | 'source') => void
}

export type FilePreviewPanelProps = {
  file: PreviewFile
  onClose?: () => void
  className?: string
  /** Markdown 初值：预览还是源码。 */
  defaultMarkdownMode?: 'preview' | 'source'
  /** 文本预览字号（px）；不传时面板内部维护。 */
  fontSize?: number
  /** 双指调字号结束后的提交；宿主据此持久化并在多个预览间共享。 */
  onFontSizeChange?: (fontSize: number) => void
  /** 追加在头部动作区末尾的宿主动作。 */
  headerActions?: ReactNode
  /** Markdown 上下文变化时通知宿主；面板卸载时传 null。 */
  onMarkdownContextChange?: (context: FilePreviewMarkdownContext | null) => void
}

type LoadState = 'idle' | 'loading' | 'ready' | 'error'

export function FilePreviewPanel({ file, onClose, className, defaultMarkdownMode = 'preview', fontSize, onFontSizeChange, headerActions, onMarkdownContextChange }: FilePreviewPanelProps) {
  const services = useFilePreview()
  const t = useFilePreviewT()
  const resolution = useMemo(() => resolveViewer(file), [file])
  const [text, setText] = useState('')
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [state, setState] = useState<LoadState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [markdownMode, setMarkdownMode] = useState<'preview' | 'source'>(defaultMarkdownMode)
  const [csvMode, setCsvMode] = useState<'table' | 'text'>('table')
  const [wrap, setWrap] = useState(false)
  const requestRef = useRef(0)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [innerFontSize, setInnerFontSize] = useState(() => normalizePreviewFontSize(fontSize ?? PREVIEW_FONT_SIZE_DEFAULT))
  const [fontHud, setFontHud] = useState<number | null>(null)
  const hudTimerRef = useRef<number | null>(null)
  const activeFontSize = fontSize ?? innerFontSize
  const textual = resolution.kind === 'markdown' || resolution.kind === 'code' || resolution.kind === 'csv'

  useEffect(() => {
    if (fontSize !== undefined) setInnerFontSize(normalizePreviewFontSize(fontSize))
  }, [fontSize])

  useEffect(
    () => () => {
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
    },
    [],
  )

  const onMarkdownContextChangeRef = useRef(onMarkdownContextChange)

  useEffect(() => {
    onMarkdownContextChangeRef.current = onMarkdownContextChange
  }, [onMarkdownContextChange])

  useEffect(() => {
    onMarkdownContextChangeRef.current?.({
      isMarkdown: resolution.kind === 'markdown',
      markdownMode,
      text,
      complete: nextOffset === null,
      scrollRef: bodyRef,
      setMarkdownMode,
    })
  }, [markdownMode, nextOffset, resolution.kind, text])

  useEffect(
    () => () => {
      onMarkdownContextChangeRef.current?.(null)
    },
    [],
  )

  const applyFontScale = useCallback((scale: number) => {
    panelRef.current?.style.setProperty('--fpv-font-scale', String(scale))
  }, [])

  usePinchFontSize(bodyRef, {
    value: activeFontSize,
    enabled: textual,
    onPreview: (next) => applyFontScale(rawPreviewFontScale(next)),
    onCommit: (next) => {
      // 手势中直接改过 DOM 样式：提交时先把变量落回归一化值，避免 React 因 prop 未变而不重设。
      applyFontScale(previewFontScale(next))
      setInnerFontSize(next)
      onFontSizeChange?.(next)
      setFontHud(next)
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
      hudTimerRef.current = window.setTimeout(() => {
        hudTimerRef.current = null
        setFontHud(null)
      }, 900)
    },
  })

  const loadText = useCallback(
    async (offset: number) => {
      if (!services.readText) {
        setState('error')
        setError(t('filePreview.unsupported'))
        return
      }
      const requestId = ++requestRef.current
      setState((current) => (offset === 0 ? 'loading' : current))
      setError(null)
      try {
        const chunk = await services.readText(file.path, offset)
        if (requestId !== requestRef.current) return
        setText((previous) => (offset > 0 ? `${previous}${chunk.content}` : chunk.content))
        setNextOffset(chunk.nextOffset)
        setState('ready')
      } catch (cause) {
        if (requestId !== requestRef.current) return
        const message = cause instanceof Error ? cause.message : String(cause)
        setError(message.includes('size-limit') ? t('filePreview.sizeLimit') : message)
        setState('error')
      }
    },
    [file.path, services, t],
  )

  // 换文件就重置全部视图态：否则上一份的 Markdown 模式/换行开关会串到新文件。
  // biome-ignore lint/correctness/useExhaustiveDependencies: file.path 是重置信号
  useEffect(() => {
    setText('')
    setNextOffset(null)
    setError(null)
    setMarkdownMode(defaultMarkdownMode)
    setCsvMode('table')
    setWrap(false)
    if (resolution.binary) {
      setState('ready')
      return
    }
    if (file.unsupportedReason || resolution.unsupportedKey) {
      setState('ready')
      return
    }
    void loadText(0)
  }, [file.path, resolution.binary])

  const notice = useMemo(() => {
    if (resolution.unsupportedKey) return t(resolution.unsupportedKey)
    if (file.unsupportedReason === 'size-limit') return t('filePreview.sizeLimit')
    if (file.unsupportedReason === 'binary-preview') return t('filePreview.unsupported')
    if (file.unsupportedReason) return t('filePreview.unsupportedKind')
    return null
  }, [file.unsupportedReason, resolution.unsupportedKey, t])

  const name = file.name ?? file.path.split('/').pop() ?? file.path
  const canCopy = resolution.kind === 'code' || resolution.kind === 'csv' || (resolution.kind === 'markdown' && markdownMode === 'source')

  const body = (() => {
    if (notice) return <div className="fpv-empty">{notice}</div>
    if (state === 'error') {
      return (
        <div className="fpv-empty">
          <span>{error ?? t('filePreview.loadFailed')}</span>
          <button type="button" className="fpv-btn" onClick={() => void loadText(0)}>
            {t('filePreview.retry')}
          </button>
        </div>
      )
    }
    if (resolution.kind === 'image') return <ImageView path={file.path} resetKey={`${file.path}:${file.mtimeMs ?? 0}`} />
    if (resolution.kind === 'pdf') return <PdfView path={file.path} resetKey={`${file.path}:${file.mtimeMs ?? 0}`} />
    if (state === 'loading') {
      return (
        <div className="fpv-empty">
          <span className="spin spin-sm" />
          <span>{t('filePreview.loading')}</span>
        </div>
      )
    }
    if (text === '') return <div className="fpv-empty">{t('filePreview.sourceEmpty')}</div>

    if (resolution.kind === 'markdown') {
      return markdownMode === 'preview' ? <MarkdownView text={text} sourcePath={file.path} themeMode={services.theme} /> : <CodeView text={text} language="markdown" wrap={wrap} />
    }
    if (resolution.kind === 'csv') {
      return csvMode === 'table' ? <CsvView text={text} path={file.path} /> : <CodeView text={text} language="csv" wrap={wrap} />
    }
    return <CodeView text={text} language={resolution.language} wrap={wrap} />
  })()

  return (
    <div ref={panelRef} className={className ? `fpv-panel ${className}` : 'fpv-panel'} style={{ '--fpv-font-scale': previewFontScale(activeFontSize) } as CSSProperties}>
      <div className="fpv-head">
        {onClose ? (
          <button type="button" className="fpv-icon-btn" onClick={onClose} aria-label={t('filePreview.close')}>
            <ChevronLeft />
          </button>
        ) : null}
        <div className="fpv-head-title">
          <div className="fpv-title">{name}</div>
          <div className="fpv-subtitle">{file.subtitle ?? file.path}</div>
        </div>
        <div className="fpv-actions">
          {resolution.kind === 'markdown' ? (
            <button type="button" className="fpv-btn" onClick={() => setMarkdownMode((mode) => (mode === 'preview' ? 'source' : 'preview'))}>
              {markdownMode === 'preview' ? t('filePreview.markdownSource') : t('filePreview.markdownPreview')}
            </button>
          ) : null}
          {resolution.kind === 'csv' ? (
            <button type="button" className="fpv-btn" onClick={() => setCsvMode((mode) => (mode === 'table' ? 'text' : 'table'))}>
              {csvMode === 'table' ? t('filePreview.markdownSource') : t('filePreview.markdownPreview')}
            </button>
          ) : null}
          {resolution.kind === 'code' || (resolution.kind === 'csv' && csvMode === 'text') || (resolution.kind === 'markdown' && markdownMode === 'source') ? (
            <button type="button" className={wrap ? 'fpv-icon-btn is-active' : 'fpv-icon-btn'} onClick={() => setWrap((value) => !value)} aria-label={t('filePreview.codeWrap')}>
              <WrapText />
            </button>
          ) : null}
          {canCopy ? (
            <button
              type="button"
              className="fpv-icon-btn"
              aria-label={t('filePreview.copy')}
              onClick={() => {
                void copyText(services, text)
              }}
            >
              <Copy />
            </button>
          ) : null}
          {headerActions}
          {state === 'loading' ? <LoaderCircle className="fpv-spin" /> : null}
        </div>
      </div>
      <div className="fpv-body" ref={bodyRef}>
        {body}
        {nextOffset !== null ? (
          <button type="button" className="fpv-btn fpv-btn-block" onClick={() => void loadText(nextOffset)}>
            {t('filePreview.loadMore')}
          </button>
        ) : null}
      </div>
      {fontHud !== null ? <div className="fpv-font-hud">{t('filePreview.fontSize', { percent: Math.round((fontHud / PREVIEW_FONT_SIZE_DEFAULT) * 100) })}</div> : null}
    </div>
  )
}
