/// <reference path="../env.d.ts" />
import { useEffect, useRef, useState } from 'react'
import { useFilePreview, useFilePreviewT } from '../host'

/**
 * PDF 预览：pdfjs 逐页渲染到 canvas。
 *
 * 桌面走的是独立 `pdf-viewer.html` + iframe（沙箱 renderer 会崩才这么绕），
 * 手机没有第二个 document，直接在 WebView 里画 canvas：
 * - 动态 import：pdfjs 约 1MB，只有真的打开 PDF 才付这个代价；
 * - 按容器宽度算缩放，逐页铺开（手机屏幕窄，滚动翻阅比翻页器顺手）；
 * - 页数上限保护：几百页的 PDF 一次性建几十个 canvas 会直接 OOM。
 */
const MAX_RENDER_PAGES = 40

/**
 * pdfjs 的 ESM worker：`GlobalWorkerOptions.workerSrc` 会让 pdfjs 用**经典** worker 加载
 * `.mjs`，在 WebView 里会静默挂死（getDocument 永不 settle）。所以自己建 module worker
 * 并把 `workerPort` 交给 pdfjs；拿不到 port 时再退回 workerSrc。
 */
async function createPdfjs() {
  const pdfjs = await import('pdfjs-dist')
  const importedUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  // dev 下 `?url` 会把这个查询串原样带回，拿它建 module worker 会静默挂死（worker 脚本
  // 变成了一个 JS 模块而不是 worker 入口）。生产构建产出带 hash 的静态路径，strip 是 no-op。
  const workerUrl = importedUrl.replace(/\?url$/, '')
  let worker: Worker | null = null
  try {
    worker = new Worker(workerUrl, { type: 'module' })
    pdfjs.GlobalWorkerOptions.workerPort = worker
  } catch {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
  }
  return { pdfjs, worker }
}

export function PdfView({ path, resetKey }: { path: string; resetKey: string }) {
  const services = useFilePreview()
  const t = useFilePreviewT()
  const [state, setState] = useState<'loading' | 'rendering' | 'ready' | 'error' | 'too-large'>('loading')
  const [pageCount, setPageCount] = useState(0)
  const [renderedCount, setRenderedCount] = useState(0)
  const pagesRef = useRef<HTMLDivElement>(null)
  const [bytes, setBytes] = useState<Uint8Array | null>(null)

  // 先取字节（宿主负责分块拼接），体积超限与读取失败都在这一层暴露。
  useEffect(() => {
    if (!services.readBinary) {
      setState('error')
      return
    }
    let active = true
    setState('loading')
    setBytes(null)
    void services
      .readBinary(path)
      .then((content) => {
        if (active) setBytes(content.bytes)
      })
      .catch((cause: unknown) => {
        if (!active) return
        const message = cause instanceof Error ? cause.message : String(cause)
        setState(message.includes('size-limit') ? 'too-large' : 'error')
      })
    return () => {
      active = false
    }
  }, [path, services])

  // 再交给 pdfjs：渲染任务与文档都要在卸载时销毁，否则换文件会累积内存。
  // biome-ignore lint/correctness/useExhaustiveDependencies: resetKey 是「重新渲染」的显式信号
  useEffect(() => {
    if (!bytes) return
    const container = pagesRef.current
    if (!container) return
    let active = true
    let destroyDocument: (() => void) | null = null
    let cancelledRender: (() => void) | null = null
    let worker: Worker | null = null

    void (async () => {
      try {
        const pdfjsModule = await createPdfjs()
        worker = pdfjsModule.worker
        const loadingTask = pdfjsModule.pdfjs.getDocument({ data: bytes.slice() })
        const pdfDocument = await loadingTask.promise
        destroyDocument = () => {
          void loadingTask.destroy()
        }
        if (!active) return
        const total = pdfDocument.numPages
        setPageCount(total)
        setState('rendering')
        container.textContent = ''
        setRenderedCount(0)

        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const limit = Math.min(total, MAX_RENDER_PAGES)
        for (let pageNumber = 1; pageNumber <= limit; pageNumber += 1) {
          if (!active) return
          const page = await pdfDocument.getPage(pageNumber)
          const baseViewport = page.getViewport({ scale: 1 })
          const availableWidth = Math.max(240, container.clientWidth - 2)
          const scale = (availableWidth / baseViewport.width) * dpr
          const viewport = page.getViewport({ scale })

          const canvas = window.document.createElement('canvas')
          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          canvas.className = 'fpv-pdf-page'
          canvas.style.width = `${Math.floor(viewport.width / dpr)}px`
          canvas.style.height = `${Math.floor(viewport.height / dpr)}px`
          container.append(canvas)

          const context = canvas.getContext('2d')
          if (!context) continue
          const task = page.render({ canvasContext: context, viewport, canvas })
          cancelledRender = () => task.cancel()
          await task.promise.catch(() => undefined)
          if (!active) return
          setRenderedCount(pageNumber)
        }
        if (active) setState('ready')
      } catch {
        if (active) setState('error')
      }
    })()

    return () => {
      active = false
      cancelledRender?.()
      destroyDocument?.()
      // port 是我们自己建的：文档销毁后要显式 terminate，否则旧 worker 会一直活着。
      worker?.terminate()
    }
  }, [bytes, resetKey])

  if (state === 'too-large') return <div className="fpv-empty">{t('filePreview.sizeLimit')}</div>
  if (state === 'error') return <div className="fpv-empty">{t('filePreview.pdfFailed')}</div>

  // 容器必须常驻：ref 一旦挂在上面的条件分支里，渲染流程就永远拿不到节点（读不到就返回，
  // 状态也停在 loading）。所以这里始终渲染容器，状态只影响上方的说明行。
  const note = state === 'ready' ? `${t('filePreview.pdfPage', { page: renderedCount, total: pageCount })}${pageCount > MAX_RENDER_PAGES ? ` · ${t('filePreview.truncatedHint')}` : ''}` : t('filePreview.pdfLoading')

  return (
    <div className="fpv-pdf">
      <div className="fpv-note">{note}</div>
      <div className="fpv-pdf-pages" ref={pagesRef} />
    </div>
  )
}
