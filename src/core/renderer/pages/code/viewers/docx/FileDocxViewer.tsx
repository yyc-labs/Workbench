import { Copy, Focus, RefreshCw, Scan, Zap } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocxPreviewErrorReason } from '../../../../../shared/types'
import { toast } from '../../../../components/ui/toast'
import { Tooltip } from '../../../../components/ui/tooltip'
import { useI18n } from '../../../../i18n'
import { FileViewerOpenButton, FileViewerShell, FileViewerState } from '../fileViewerShared'
import { PdfDocumentSurface } from '../PdfDocumentSurface'
import { DocxQuickPreviewView } from './DocxQuickPreviewView'

type FileDocxViewerProps =
  | { projectPath: string; relativePath: string; filePath?: undefined; displayName?: undefined }
  | {
      /** 全局文件预览（/preview）：任意绝对路径，不在项目根目录内。 */
      filePath: string
      displayName: string
      projectPath?: undefined
      relativePath?: undefined
    }

type DocxMode = 'quick' | 'precise'
type QuickPhase = { kind: 'loading' } | { kind: 'ready'; base64: string } | { kind: 'error' }
type PrecisePhase = { kind: 'loading' } | { kind: 'pdf'; pdfBase64: string } | { kind: 'engine-missing' } | { kind: 'error'; reason: DocxPreviewErrorReason }

const DOCX_MODE_STORAGE_KEY = 'workbench.docx-viewer-mode'
const WINGET_INSTALL_COMMAND = 'winget install -e --id TheDocumentFoundation.LibreOffice --source winget'
const LIBREOFFICE_DOWNLOAD_URL = 'https://www.libreoffice.org/download/'
const LIBREOFFICE_MIRROR_URL = 'https://mirrors.tuna.tsinghua.edu.cn/libreoffice/'

const ERROR_REASON_KEYS: Record<DocxPreviewErrorReason, string> = {
  timeout: 'codeWorkspace.docxErrorTimeout',
  'conversion-failed': 'codeWorkspace.docxErrorConversionFailed',
  'output-missing': 'codeWorkspace.docxErrorConversionFailed',
  'source-changed': 'codeWorkspace.docxErrorSourceChanged',
  'source-too-large': 'codeWorkspace.docxErrorSourceTooLarge',
  'output-too-large': 'codeWorkspace.docxErrorOutputTooLarge',
  'queue-full': 'codeWorkspace.docxErrorQueueFull',
  cancelled: 'codeWorkspace.docxErrorConversionFailed',
}

/** 渲染模式是全局偏好：谁上次切到精准渲染，后续文件默认继续用精准渲染。 */
function readStoredMode(): DocxMode {
  try {
    return window.localStorage.getItem(DOCX_MODE_STORAGE_KEY) === 'precise' ? 'precise' : 'quick'
  } catch {
    return 'quick'
  }
}

function storeMode(mode: DocxMode): void {
  try {
    window.localStorage.setItem(DOCX_MODE_STORAGE_KEY, mode)
  } catch {
    // 隐私模式等场景写不进去时只影响下次默认值，不影响本次切换。
  }
}

/**
 * Word（.docx）预览：双模式并列。
 * - 快速预览（默认）：renderer 内 docx-preview 直接渲染，打开即显示，不依赖外部引擎；
 *   复杂版式与 Word 可能有差异。
 * - 精准渲染：主进程 LibreOffice headless 转 PDF，复用 PdfDocumentSurface；
 *   缺失引擎时给安装引导，转换失败给明确错误 + 重试。
 * 两种模式共用 FileViewerShell、刷新与全屏；模式选择写入 localStorage 记住。
 */
export function FileDocxViewer(props: FileDocxViewerProps) {
  const { t } = useI18n()
  const standaloneFilePath = props.filePath
  const title = props.filePath ? props.displayName : (props.relativePath ?? '')
  const projectPath = props.projectPath ?? ''
  const relativePath = props.relativePath ?? ''
  const requestSeqRef = useRef(0)
  const activeRequestIdRef = useRef<string | null>(null)
  const [mode, setMode] = useState<DocxMode>(readStoredMode)
  const [reloadKey, setReloadKey] = useState(0)
  const [fitSignal, setFitSignal] = useState(0)
  const [quickPhase, setQuickPhase] = useState<QuickPhase>({ kind: 'loading' })
  const [precisePhase, setPrecisePhase] = useState<PrecisePhase>({ kind: 'loading' })
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [surfaceLoading, setSurfaceLoading] = useState(false)
  const [surfaceError, setSurfaceError] = useState(false)

  const handleModeChange = useCallback((next: DocxMode) => {
    setMode(next)
    storeMode(next)
  }, [])

  // 快速预览：renderer 侧直接解析 OOXML，只按需读取原始 DOCX。
  useEffect(() => {
    if (mode !== 'quick') return undefined
    let disposed = false
    const seq = ++requestSeqRef.current
    setQuickPhase({ kind: 'loading' })
    void (async () => {
      try {
        const source = standaloneFilePath ? await window.electronAPI.readFilePreviewDocxSource(standaloneFilePath) : await window.electronAPI.readDocxSource(projectPath, relativePath)
        if (disposed || requestSeqRef.current !== seq) return
        setQuickPhase({ kind: 'ready', base64: source.base64 })
      } catch {
        if (!disposed && requestSeqRef.current === seq) setQuickPhase({ kind: 'error' })
      }
    })()
    return () => {
      disposed = true
    }
  }, [mode, standaloneFilePath, projectPath, relativePath, reloadKey])

  // 精准渲染：主进程转换；切换文件/刷新时取消上一次排队中任务，过期响应丢弃。
  useEffect(() => {
    if (mode !== 'precise') return undefined
    let disposed = false
    const seq = ++requestSeqRef.current
    const requestId = crypto.randomUUID()
    activeRequestIdRef.current = requestId
    setSurfaceLoading(false)
    setSurfaceError(false)
    setPrecisePhase({ kind: 'loading' })
    void (async () => {
      try {
        const result = standaloneFilePath ? await window.electronAPI.previewFilePreviewDocx(standaloneFilePath, requestId) : await window.electronAPI.docxPreview(projectPath, relativePath, requestId)
        if (disposed || requestSeqRef.current !== seq) return
        if (result.status === 'ok') {
          setSurfaceLoading(true)
          setPrecisePhase({ kind: 'pdf', pdfBase64: result.pdfBase64 })
        } else if (result.status === 'engine-missing') {
          setPrecisePhase({ kind: 'engine-missing' })
        } else {
          setPrecisePhase({ kind: 'error', reason: result.reason })
        }
      } catch {
        if (!disposed && requestSeqRef.current === seq) setPrecisePhase({ kind: 'error', reason: 'conversion-failed' })
      }
    })()
    return () => {
      disposed = true
      if (activeRequestIdRef.current) void window.electronAPI.cancelDocxPreview(activeRequestIdRef.current)
    }
  }, [mode, standaloneFilePath, projectPath, relativePath, reloadKey])

  const handleRetry = useCallback(() => setReloadKey((value) => value + 1), [])
  const handleSurfaceReady = useCallback(() => setSurfaceLoading(false), [])
  const handleSurfaceError = useCallback(() => {
    setSurfaceLoading(false)
    setSurfaceError(true)
  }, [])
  const handleSurfaceEscape = useCallback(() => setIsFullscreen(false), [])
  const switchToPrecise = useCallback(() => handleModeChange('precise'), [handleModeChange])
  const switchToQuick = useCallback(() => handleModeChange('quick'), [handleModeChange])

  const handleCopyWinget = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(WINGET_INSTALL_COMMAND)
      toast.success(t('codeWorkspace.docxCommandCopied'))
    } catch {
      toast.error(t('codeWorkspace.docxCopyCommandFailed'))
    }
  }, [t])

  const modeSwitch = (
    <div className="code-docx-mode-switch" role="group" aria-label={t('codeWorkspace.docxModeSwitchLabel')}>
      <Tooltip content={t('codeWorkspace.docxModeQuickHint')} interactive={false}>
        <button type="button" className={`code-docx-mode-switch-btn ${mode === 'quick' ? 'is-active' : ''}`} aria-pressed={mode === 'quick'} onClick={() => handleModeChange('quick')}>
          <Zap className="h-3 w-3" />
          {t('codeWorkspace.docxModeQuick')}
        </button>
      </Tooltip>
      <Tooltip content={t('codeWorkspace.docxModePreciseHint')} interactive={false}>
        <button type="button" className={`code-docx-mode-switch-btn ${mode === 'precise' ? 'is-active' : ''}`} aria-pressed={mode === 'precise'} onClick={() => handleModeChange('precise')}>
          <Focus className="h-3 w-3" />
          {t('codeWorkspace.docxModePrecise')}
        </button>
      </Tooltip>
    </div>
  )

  return (
    <FileViewerShell
      title={title}
      isFullscreen={isFullscreen}
      onFullscreenChange={setIsFullscreen}
      actions={
        <>
          {modeSwitch}
          <Tooltip content={t('codeWorkspace.viewerFitWindow')} interactive={false}>
            <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={() => setFitSignal((value) => value + 1)}>
              <Scan className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
          <Tooltip content={t('codeWorkspace.pdfRefresh')} interactive={false}>
            <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={handleRetry}>
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
          <FileViewerOpenButton {...(standaloneFilePath ? { filePath: standaloneFilePath } : { projectPath, relativePath })} />
        </>
      }
    >
      {mode === 'quick' ? (
        quickPhase.kind === 'ready' ? (
          <DocxQuickPreviewView data={quickPhase.base64} relativePath={title} reloadKey={reloadKey} onRetry={handleRetry} onUsePrecise={switchToPrecise} fitSignal={fitSignal} />
        ) : quickPhase.kind === 'error' ? (
          <div className="code-file-viewer-unsupported code-file-viewer--center max-w-xl">
            <h2 className="code-file-viewer-unsupported-title">{t('codeWorkspace.docxErrorTitle')}</h2>
            <p className="code-file-viewer-unsupported-hint">{t('codeWorkspace.docxSourceReadFailed')}</p>
            <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.docxQuickErrorHint')}</p>
            <div className="mt-5 flex items-center gap-3">
              <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={handleRetry}>
                {t('codeWorkspace.docxRetry')}
              </button>
              <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={switchToPrecise}>
                {t('codeWorkspace.docxSwitchToPrecise')}
              </button>
            </div>
          </div>
        ) : (
          <div className="code-file-viewer-unsupported code-file-viewer--center">
            <p className="code-file-viewer-unsupported-hint">{t('codeWorkspace.docxQuickRendering')}</p>
          </div>
        )
      ) : precisePhase.kind === 'pdf' ? (
        <div className="code-file-viewer-pdf-viewport">
          <PdfDocumentSurface src={precisePhase.pdfBase64} ariaLabel={title} reloadKey={reloadKey} fitSignal={fitSignal} onReady={handleSurfaceReady} onError={handleSurfaceError} onEscape={handleSurfaceEscape} />
          {surfaceLoading || surfaceError ? (
            <div className="code-file-viewer-pdf-overlay">
              <FileViewerState loading={surfaceLoading} error={surfaceError ? t('codeWorkspace.pdfLoadFailed') : undefined} />
            </div>
          ) : null}
        </div>
      ) : precisePhase.kind === 'engine-missing' ? (
        <div className="code-file-viewer-unsupported code-file-viewer--center max-w-xl">
          <h2 className="code-file-viewer-unsupported-title">{t('codeWorkspace.docxEngineMissingTitle')}</h2>
          <p className="code-file-viewer-unsupported-hint">{t('codeWorkspace.docxEngineMissingDescription')}</p>
          <div className="mt-5 w-full max-w-lg rounded-md border border-[color:var(--color-border)] p-4 text-left">
            <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t('codeWorkspace.docxInstallWingetLabel')}</p>
            <div className="mt-2 flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-[color:var(--color-muted)] px-2 py-1 text-xs text-[color:var(--color-foreground)]">{WINGET_INSTALL_COMMAND}</code>
              <button type="button" className="code-editor-preview-mode-btn inline-flex shrink-0 items-center gap-1.5" onClick={() => void handleCopyWinget()}>
                <Copy className="h-3.5 w-3.5" />
                {t('codeWorkspace.docxCopyCommand')}
              </button>
            </div>
            <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.docxInstallWingetHint')}</p>
            <p className="mt-3 text-sm text-[color:var(--color-foreground)]">
              <a className="underline underline-offset-2" href={LIBREOFFICE_DOWNLOAD_URL} target="_blank" rel="noreferrer">
                {t('codeWorkspace.docxInstallSiteLabel')}
              </a>
            </p>
            <p className="mt-1 text-sm text-[color:var(--color-foreground)]">
              <a className="underline underline-offset-2" href={LIBREOFFICE_MIRROR_URL} target="_blank" rel="noreferrer">
                {t('codeWorkspace.docxInstallMirrorLabel')}
              </a>
            </p>
            <p className="mt-3 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.docxEngineMissingHint')}</p>
          </div>
          <div className="mt-5 flex items-center gap-3">
            <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={handleRetry}>
              {t('codeWorkspace.docxRecheck')}
            </button>
            <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={switchToQuick}>
              {t('codeWorkspace.docxSwitchToQuick')}
            </button>
          </div>
        </div>
      ) : precisePhase.kind === 'error' ? (
        <div className="code-file-viewer-unsupported code-file-viewer--center">
          <h2 className="code-file-viewer-unsupported-title">{t('codeWorkspace.docxErrorTitle')}</h2>
          <p className="code-file-viewer-unsupported-hint">{t(ERROR_REASON_KEYS[precisePhase.reason])}</p>
          <div className="mt-5 flex items-center gap-3">
            <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={handleRetry}>
              {t('codeWorkspace.docxRetry')}
            </button>
            <button type="button" className="code-editor-preview-mode-btn inline-flex items-center gap-1.5" onClick={switchToQuick}>
              {t('codeWorkspace.docxSwitchToQuick')}
            </button>
          </div>
        </div>
      ) : (
        <div className="code-file-viewer-unsupported code-file-viewer--center">
          <p className="code-file-viewer-unsupported-hint">{t('codeWorkspace.docxConverting')}</p>
        </div>
      )}
    </FileViewerShell>
  )
}
