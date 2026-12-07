import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useEffectiveTheme } from '../../../hooks/useEffectiveTheme'
import { dispatchHostShortcut, type HostShortcutMessage } from '../../../lib/appHostShortcut'
import { base64ToUint8Array } from '../../../lib/bytes'
import { usePreviewIframeMouseGestureBridge } from './fileViewerShared'

type PdfFrameMessage = { type: 'pdf:ready' } | { type: 'pdf:error' } | { type: 'pdf:escape' } | HostShortcutMessage

type PdfDocumentSurfaceProps = {
  /** PDF 二进制的 base64（不带 data: 前缀）。与 bytes 二选一，优先用 bytes。 */
  src?: string
  /** PDF 原始字节：全局预览页/项目预览已改为字节级 IPC，不再经过 base64。 */
  bytes?: Uint8Array | null
  ariaLabel: string
  /** 变化时向 iframe 重发 pdf:open（宿主刷新按钮语义）。 */
  reloadKey?: number
  /** 递增信号：请求渲染面切到自适应窗口宽度（宿主“自适应”按钮语义）。 */
  fitSignal?: number
  onReady?: () => void
  onError?: () => void
  onEscape?: () => void
}

/**
 * PDF 文档渲染面（iframe + pdf-viewer.html + postMessage 协议），从 FilePdfViewer
 * 提取的最小组件（18 号计划 v2④）：DOCX 精准渲染复用同一渲染面，宿主自持
 * FileViewerShell 与工具栏，本组件只负责文档加载、主题同步与滚轮缩放手势。
 *
 * 不使用 Chromium 内置 PDF viewer：Electron 42 沙箱 renderer 崩溃（见 FilePdfViewer 注释）。
 */
export function PdfDocumentSurface({ src, bytes, ariaLabel, reloadKey = 0, fitSignal = 0, onReady, onError, onEscape }: PdfDocumentSurfaceProps) {
  const theme = useEffectiveTheme()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const lastFitSignalRef = useRef(fitSignal)
  usePreviewIframeMouseGestureBridge(iframeRef)

  const viewerSrc = useMemo(() => new URL('pdf-viewer.html', window.location.href).href, [])
  // bytes 优先：新链路直接传字节，省掉 base64 解码；docx 精准渲染仍传 base64。
  const pdfData = useMemo(() => bytes ?? (src ? base64ToUint8Array(src) : null), [bytes, src])

  const postToFrame = useCallback((message: unknown) => {
    iframeRef.current?.contentWindow?.postMessage(message, '*')
  }, [])

  // 新文档/刷新：向 frame 重发 pdf:open，由 frame 从头重建。
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey 仅作为刷新触发信号，effect 体无需引用。
  useEffect(() => {
    if (!pdfData) return
    postToFrame({ type: 'pdf:open', data: pdfData })
  }, [pdfData, postToFrame, reloadKey])

  // frame 主题与工作区保持同步。
  useEffect(() => {
    postToFrame({ type: 'pdf:theme', theme })
  }, [theme, postToFrame])

  // 自适应按钮：只在信号变化后转发，挂载时的初始值不触发（保留已存缩放）。
  useEffect(() => {
    if (lastFitSignalRef.current === fitSignal) return
    lastFitSignalRef.current = fitSignal
    postToFrame({ type: 'pdf:fit' })
  }, [fitSignal, postToFrame])

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const message = event.data as PdfFrameMessage | undefined
      if (!message || typeof message.type !== 'string') return
      switch (message.type) {
        case 'pdf:ready':
          onReady?.()
          break
        case 'pdf:error':
          onError?.()
          break
        case 'pdf:escape':
          onEscape?.()
          break
        // frame 有键盘焦点时宿主拿不到 keydown：PDF 渲染面把应用级组合键回传到这里。
        case 'preview:host-shortcut':
          dispatchHostShortcut(message)
          break
        default:
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [onReady, onError, onEscape])

  return (
    <iframe
      ref={iframeRef}
      src={viewerSrc}
      title={ariaLabel}
      aria-label={ariaLabel}
      className="code-file-viewer-iframe"
      sandbox="allow-scripts allow-same-origin"
      onLoad={() => {
        postToFrame({ type: 'pdf:theme', theme })
        if (pdfData) postToFrame({ type: 'pdf:open', data: pdfData })
      }}
    />
  )
}
