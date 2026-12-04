import { RefreshCw } from 'lucide-react'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { FILE_PREVIEW_BINARY_KINDS } from '../../../shared/filePreviewRules'
import { MonacoTextViewer, type MonacoTextViewerHandle } from '../../components/MonacoTextViewer'
import { ZoomPanViewport } from '../../components/ZoomPanViewport'
import { useI18n } from '../../i18n'
import { base64ToUint8Array } from '../../lib/bytes'
import { pinSvgImageIntrinsicSize } from '../../lib/svgImageIntrinsicSize'
import type { FilePreviewActive } from '../../stores/appStore.filePreviewSlice'
import { inferLanguageFromRelativePath } from '../code/code.helpers'
import { parseDelimited } from '../code/viewers/csvParser'
import { PdfDocumentSurface } from '../code/viewers/PdfDocumentSurface'

export type FilePreviewBinarySource = {
  status: 'loading' | 'ready' | 'error'
  base64: string
  mimeType: string
  blobUrl: string
  error: string | null
  reload: () => void
}

/** 图片/PDF/音视频二进制加载：IPC 取 base64，转 blob URL 供媒体标签使用。 */
export function useFilePreviewBinarySource(active: FilePreviewActive | null): FilePreviewBinarySource {
  const path = active?.path ?? null
  const needsBinary = Boolean(active && FILE_PREVIEW_BINARY_KINDS.has(active.kind))
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(needsBinary)
  const [payload, setPayload] = useState<{ base64: string; mimeType: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: path/needsBinary/attempt 即重读触发信号，effect 体只依赖这三者派生值。
  useEffect(() => {
    if (!path || !needsBinary) {
      setLoading(false)
      setPayload(null)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setPayload(null)
    setError(null)
    void window.electronAPI
      .readFilePreviewBinary(path)
      .then((result) => {
        if (cancelled) return
        setPayload({ base64: result.base64, mimeType: result.mimeType })
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : String(err))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [path, needsBinary, attempt])

  const blobUrl = useMemo(() => {
    if (!payload) return ''
    const bytes = base64ToUint8Array(payload.base64)
    return URL.createObjectURL(new Blob([bytes as BlobPart], { type: payload.mimeType }))
  }, [payload])

  useEffect(
    () => () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    },
    [blobUrl],
  )

  const reload = useCallback(() => setAttempt((value) => value + 1), [])

  return {
    status: needsBinary ? (loading ? 'loading' : payload ? 'ready' : 'error') : 'loading',
    base64: payload?.base64 ?? '',
    mimeType: payload?.mimeType ?? '',
    blobUrl,
    error,
    reload,
  }
}

function BinaryState({ loading, error, onRetry }: { loading: boolean; error: string | null; onRetry?: () => void }) {
  const { t } = useI18n()
  if (loading) {
    return (
      <div className="file-preview-state">
        <RefreshCw className="h-5 w-5 animate-spin" />
        <span>{t('filePreview.binaryLoading')}</span>
      </div>
    )
  }
  if (error) {
    return (
      <div className="file-preview-state">
        <span>{error}</span>
        {onRetry ? (
          <button type="button" className="quiet-control inline-flex items-center gap-1.5 rounded-full border border-[color:var(--color-border)] px-3 py-1 text-xs" onClick={onRetry}>
            <RefreshCw className="h-3.5 w-3.5" />
            {t('filePreview.reload')}
          </button>
        ) : null}
      </div>
    )
  }
  return null
}

export function FilePreviewImageSurface({ binary, displayName }: { binary: FilePreviewBinarySource; displayName: string }) {
  const { t } = useI18n()
  const [imageError, setImageError] = useState(false)
  const isSvg = displayName.toLowerCase().endsWith('.svg')
  if (binary.status !== 'ready') return <BinaryState loading={binary.status === 'loading'} error={binary.error} onRetry={binary.status === 'error' ? binary.reload : undefined} />
  return (
    <div className="file-preview-image-wrap">
      <ZoomPanViewport resetKey={binary.blobUrl}>
        <div className="code-file-viewer-image-canvas">
          {/* key=blobUrl：切换文件必须换掉 <img> 节点，否则 svg 内联尺寸会串到下一个文件。 */}
          <img
            key={binary.blobUrl}
            src={binary.blobUrl}
            alt={displayName}
            draggable={false}
            className="code-file-viewer-image"
            onError={() => setImageError(true)}
            onLoad={(event) => {
              setImageError(false)
              if (isSvg) pinSvgImageIntrinsicSize(event)
            }}
          />
        </div>
      </ZoomPanViewport>
      {imageError ? <div className="file-preview-state">{t('codeWorkspace.imageLoadFailed')}</div> : null}
    </div>
  )
}

export function FilePreviewPdfSurface({ binary, displayName, reloadKey }: { binary: FilePreviewBinarySource; displayName: string; reloadKey: number }) {
  const { t } = useI18n()
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: binary 对象每次渲染新建，仅其状态字段与 reloadKey 变化才是重置信号。
  useEffect(() => {
    setIsLoading(binary.status !== 'ready')
    setError(binary.status === 'error' ? binary.error : null)
  }, [binary.status, binary.error, reloadKey])

  if (binary.status !== 'ready') return <BinaryState loading={binary.status === 'loading'} error={binary.error} onRetry={binary.status === 'error' ? binary.reload : undefined} />
  return (
    <div className="file-preview-pdf-wrap">
      <PdfDocumentSurface
        src={binary.base64}
        ariaLabel={displayName}
        reloadKey={reloadKey}
        onReady={() => setIsLoading(false)}
        onError={() => {
          setIsLoading(false)
          setError(t('codeWorkspace.pdfLoadFailed'))
        }}
      />
      {isLoading || error ? (
        <div className="file-preview-pdf-overlay">
          <BinaryState loading={isLoading} error={error} />
        </div>
      ) : null}
    </div>
  )
}

export function FilePreviewMediaSurface({ binary, kind, reloadKey }: { binary: FilePreviewBinarySource; kind: 'video' | 'audio'; reloadKey: number }) {
  if (binary.status !== 'ready') return <BinaryState loading={binary.status === 'loading'} error={binary.error} onRetry={binary.status === 'error' ? binary.reload : undefined} />
  return (
    <div className="file-preview-media-wrap">
      {kind === 'video' ? <video key={`${binary.blobUrl}:${reloadKey}`} src={binary.blobUrl} controls className="file-preview-media" /> : null}
      {kind === 'audio' ? <audio key={`${binary.blobUrl}:${reloadKey}`} src={binary.blobUrl} controls className="file-preview-audio" /> : null}
    </div>
  )
}

export function FilePreviewHtmlSurface({ html, reloadKey }: { html: string; reloadKey: number }) {
  const blobUrl = useMemo(() => URL.createObjectURL(new Blob([html], { type: 'text/html' })), [html])
  useEffect(
    () => () => {
      URL.revokeObjectURL(blobUrl)
    },
    [blobUrl],
  )
  return <iframe key={`${blobUrl}:${reloadKey}`} className="file-preview-html-frame" src={blobUrl} title="HTML preview" sandbox="allow-scripts allow-forms allow-modals" referrerPolicy="no-referrer" />
}

const CSV_MAX_TABLE_ROWS = 500

export function FilePreviewCsvSurface({ source, path }: { source: string; path: string }) {
  const { t } = useI18n()
  const delimiter: ',' | '\t' = path.toLowerCase().endsWith('.tsv') ? '\t' : ','
  const rows = useMemo(() => parseDelimited(source, delimiter), [source, delimiter])
  const isTruncated = rows.length > CSV_MAX_TABLE_ROWS
  const visibleRows = isTruncated ? rows.slice(0, CSV_MAX_TABLE_ROWS) : rows
  const [headerRow, ...bodyRows] = visibleRows

  if (rows.length === 0) {
    return <div className="file-preview-state">{t('filePreview.csvEmpty')}</div>
  }

  return (
    <div className="file-preview-csv-wrap">
      <table className="file-preview-csv-table">
        {headerRow ? (
          <thead>
            <tr>
              {headerRow.map((cell, index) => (
                <th key={index}>{cell}</th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {bodyRows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => (
                <td key={cellIndex}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {isTruncated ? <p className="file-preview-csv-truncated">…</p> : null}
    </div>
  )
}

export type FilePreviewCodeSurfaceHandle = {
  openFind: () => void
}

type FilePreviewCodeSurfaceProps = {
  active: FilePreviewActive
  value: string
  onChange: (nextValue: string) => void
  onSave: () => void
  className?: string
}

export const FilePreviewCodeSurface = forwardRef<FilePreviewCodeSurfaceHandle, FilePreviewCodeSurfaceProps>(function FilePreviewCodeSurface({ active, value, onChange, onSave, className }, ref) {
  const language = active.kind === 'markdown' ? 'markdown' : inferLanguageFromRelativePath(active.path)
  const monacoRef = useRef<MonacoTextViewerHandle>(null)

  useImperativeHandle(ref, () => ({ openFind: () => monacoRef.current?.openFindWidget() }), [])

  return (
    <div className={className ? `file-preview-code-surface ${className}` : 'file-preview-code-surface'}>
      <MonacoTextViewer ref={monacoRef} value={value} filePath={active.path} language={language} readOnly={false} onChange={onChange} onSave={onSave} modelNamespace="file-preview" stickyScroll />
    </div>
  )
})
