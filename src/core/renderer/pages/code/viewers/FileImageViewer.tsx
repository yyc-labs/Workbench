import { Check, Code2, Copy, Eye } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { ZoomPanViewport } from '../../../components/ZoomPanViewport'
import { useI18n } from '../../../i18n'
import { pinSvgImageIntrinsicSize } from '../../../lib/svgImageIntrinsicSize'
import { MonacoCodeEditor } from '../MonacoCodeEditor'
import { FileViewerOpenButton, FileViewerShell } from './fileViewerShared'

const MAX_SVG_RASTER_EDGE = 4096

function resolveSvgRasterSize(image: HTMLImageElement, sourceText: string | null): { width: number; height: number } {
  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
    return { width: image.naturalWidth, height: image.naturalHeight }
  }
  if (sourceText) {
    try {
      const root = new DOMParser().parseFromString(sourceText, 'image/svg+xml').documentElement
      const parseLength = (name: string) => {
        const match = root
          .getAttribute(name)
          ?.trim()
          .match(/^([\d.]+)(?:px)?$/i)
        return match ? Number(match[1]) : 0
      }
      const width = parseLength('width')
      const height = parseLength('height')
      if (width > 0 && height > 0) return { width, height }
      const viewBox = (root.getAttribute('viewBox') ?? '')
        .trim()
        .split(/[\s,]+/)
        .map(Number)
      if (viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0) return { width: viewBox[2], height: viewBox[3] }
    } catch {
      // Fall through to the square fallback below.
    }
  }
  return { width: 1024, height: 1024 }
}

async function rasterizeSvgToPngBase64(src: string, sourceText: string | null): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()

  const natural = resolveSvgRasterSize(image, sourceText)
  const scale = Math.min(1, MAX_SVG_RASTER_EDGE / Math.max(natural.width, natural.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(natural.width * scale))
  canvas.height = Math.max(1, Math.round(natural.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D context unavailable')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png').split(',')[1] ?? ''
}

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

  // data URL 的 base64 部分就是文件原文，直接在 renderer 侧解码为文本即可得到 SVG 源码。
  const sourceText = useMemo(() => {
    if (!isSvg) return null
    try {
      const base64 = src.slice(src.indexOf(',') + 1)
      const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
      return new TextDecoder('utf-8').decode(bytes)
    } catch {
      return ''
    }
  }, [isSvg, src])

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
            <img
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
