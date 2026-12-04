import { Check, Code2, Copy, Eye } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ZoomPanViewport } from '../../../components/ZoomPanViewport'
import { useI18n } from '../../../i18n'
import { pinSvgImageIntrinsicSize } from '../../../lib/svgImageIntrinsicSize'
import { decodeSvgSourceTextFromDataUrl, rasterizeSvgToPngBase64 } from '../../../lib/svgRaster'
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
  // SVG 源码视图/导出尺寸需要原文：`yyc-file://` 流式地址下直接取文本，data URL 则就地解码。
  const [sourceText, setSourceText] = useState<string | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: src is the reset trigger for viewer mode/copy state
  useEffect(() => {
    setMode('image')
    setSvgCopyStatus('idle')
  }, [src])

  useEffect(() => {
    if (!isSvg) {
      setSourceText(null)
      return
    }
    const inline = decodeSvgSourceTextFromDataUrl(src)
    if (inline !== null) {
      setSourceText(inline)
      return
    }
    let cancelled = false
    void fetch(src)
      .then((response) => response.text())
      .then((text) => {
        if (!cancelled) setSourceText(text)
      })
      .catch(() => {
        if (!cancelled) setSourceText(null)
      })
    return () => {
      cancelled = true
    }
  }, [isSvg, src])

  useEffect(() => {
    if (svgCopyStatus === 'idle') return
    const timer = window.setTimeout(() => setSvgCopyStatus('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [svgCopyStatus])

  const svgCopyLabel = svgCopyStatus === 'copied' ? t('common.copied') : svgCopyStatus === 'error' ? t('codeWorkspace.svgCopyImageFailed') : t('common.copy')

  /**
   * SVG 统一用 data URL 渲染/栅格化：`yyc-file://` 是跨源资源，canvas 一旦绘制就被污染，
   * `toDataURL` 会抛 SecurityError（「复制为图片」就挂了）。SVG 是文本，已拿到原文时重建 data URL 成本极低。
   */
  const imageSrc = isSvg && sourceText && !src.startsWith('data:') ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sourceText)}` : src

  const copySvgAsImage = async () => {
    try {
      const pngBase64 = await rasterizeSvgToPngBase64(imageSrc, sourceText)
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
        <ZoomPanViewport resetKey={`${imageSrc}:${loadedAt}`}>
          <div className="code-file-viewer-image-canvas">
            {/* key={imageSrc}: switching files must not reuse the <img> node. The
                svg intrinsic-size pin writes inline width/height imperatively,
                and React never clears them on a src change — a reused node
                keeps the previous svg's box, so the viewport's reset fit would
                measure (and inherit) the old file's zoom. */}
            <img
              key={imageSrc}
              src={imageSrc}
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
