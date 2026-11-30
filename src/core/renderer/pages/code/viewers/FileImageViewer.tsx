import { Check, Code2, Copy, Eye } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { ZoomPanViewport } from '../../../components/ZoomPanViewport'
import { useI18n } from '../../../i18n'
import { decodeSvgSourceTextFromDataUrl, rasterizeSvgToPngBase64 } from '../../../lib/svgRaster'
import { pinSvgImageIntrinsicSize } from '../../../lib/svgImageIntrinsicSize'
import { MonacoCodeEditor } from '../MonacoCodeEditor'
import { FileViewerOpenButton, FileViewerShell } from './fileViewerShared'

type FileImageViewerProps = {
  src: string
  projectPath: string
  relativePath: string
  monacoTheme: 'vs' | 'vs-dark'
}

type ImageViewMode = 'image' | 'source'

export function FileImageViewer({ src, projectPath, relativePath, monacoTheme }: FileImageViewerProps) {
  const { t } = useI18n()
  const [error, setError] = useState<string | null>(null)
  const [loadedAt, setLoadedAt] = useState(0)
  const isSvg = relativePath.toLowerCase().endsWith('.svg')
  const [mode, setMode] = useState<ImageViewMode>('image')
  const [svgCopyStatus, setSvgCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle')

  // biome-ignore lint/correctness/useExhaustiveDependencies: src is the reset trigger for viewer mode/copy state
  useEffect(() => {
    setMode('image')
    setSvgCopyStatus('idle')
  }, [src])

  useEffect(() => {
    if (svgCopyStatus === 'idle') return
    const timer = window.setTimeout(() => setSvgCopyStatus('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [svgCopyStatus])

  const sourceText = useMemo(() => (isSvg ? decodeSvgSourceTextFromDataUrl(src) : null), [isSvg, src])

  const svgCopyLabel = svgCopyStatus === 'copied' ? t('common.copied') : svgCopyStatus === 'error' ? t('codeWorkspace.svgCopyImageFailed') : t('common.copy')

  const copySvgAsImage = async () => {
    try {
      const pngBase64 = await rasterizeSvgToPngBase64(src, sourceText)
      const copied = await window.electronAPI.writeClipboardImagePngBase64(pngBase64)
      setSvgCopyStatus(copied ? 'copied' : 'error')
    } catch {
      setSvgCopyStatus('error')
    }
  }

  return (
    <FileViewerShell
      title={relativePath}
      actions={
        <>
          {isSvg && (
            <>
              <div className="code-editor-preview-mode-group">
                <button type="button" className={`code-editor-preview-mode-btn ${mode === 'image' ? 'is-active' : ''}`} onClick={() => setMode('image')} title={t('codeWorkspace.svgViewImage')}>
                  <Eye className="h-3.5 w-3.5" />
                  {t('codeWorkspace.svgViewImage')}
                </button>
                <button type="button" className={`code-editor-preview-mode-btn ${mode === 'source' ? 'is-active' : ''}`} onClick={() => setMode('source')} title={t('codeWorkspace.svgViewSource')}>
                  <Code2 className="h-3.5 w-3.5" />
                  {t('codeWorkspace.svgViewSource')}
                </button>
              </div>
              <button type="button" className="code-editor-preview-mode-btn" onClick={() => void copySvgAsImage()} title={svgCopyLabel}>
                {svgCopyStatus === 'copied' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {svgCopyLabel}
              </button>
            </>
          )}
          <FileViewerOpenButton projectPath={projectPath} relativePath={relativePath} />
        </>
      }
    >
      {error ? (
        <div className="code-file-viewer-error">{error}</div>
      ) : isSvg && mode === 'source' ? (
        <MonacoCodeEditor filePath={relativePath} value={sourceText ?? ''} language="xml" theme={monacoTheme} isReadOnly onChange={() => {}} onSave={() => {}} />
      ) : (
        <ZoomPanViewport resetKey={`${src}:${loadedAt}`}>
          <div className="code-file-viewer-image-canvas">
            {/* key={src}: switching files must not reuse the <img> node. The
                svg intrinsic-size pin writes inline width/height imperatively,
                and React never clears them on a src change — a reused node
                keeps the previous svg's box, so the viewport's reset fit would
                measure (and inherit) the old file's zoom. */}
            <img
              key={src}
              src={src}
              alt={relativePath}
              draggable={false}
              className="code-file-viewer-image"
              onLoad={(event) => {
                setLoadedAt((value) => value + 1)
                // Percentage-rooted svgs lay out at 0x0 in this max-content
                // chain; pin intrinsic px from natural size when needed.
                if (isSvg) pinSvgImageIntrinsicSize(event)
              }}
              onError={() => setError(t('codeWorkspace.imageLoadFailed'))}
            />
          </div>
        </ZoomPanViewport>
      )}
    </FileViewerShell>
  )
}
