import { X } from 'lucide-react'
import { ModalShell } from '../../components/ModalShell'
import { ZoomPanViewport } from '../../components/ZoomPanViewport'

export type AgentImagePreviewState = { src: string; name: string }

/** 图片附件查看弹窗：与文件预览共用缩放视口，滚轮缩放、拖动平移、双击复位。 */
export function AgentImageLightbox({ preview, onClose }: { preview: AgentImagePreviewState | null; onClose: () => void }) {
  return (
    <ModalShell open={Boolean(preview)} onClose={onClose} widthClassName="max-w-[min(1440px,calc(100vw-32px))]" baseZIndex={1240} ariaLabel={preview?.name ?? ''} overlayClassName="backdrop-blur-0 bg-black/35" panelClassName="code-markdown-image-preview-modal p-4 sm:p-5">
      <div className="flex h-full min-h-0 flex-col">
        <div className="mb-3 flex min-w-0 items-center justify-between gap-4">
          <p className="truncate text-sm font-semibold text-[color:var(--color-foreground)]">{preview?.name}</p>
          <button type="button" className="quiet-control flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 text-[color:var(--color-muted-foreground)]" onClick={onClose} aria-label={preview?.name}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <ZoomPanViewport resetKey={preview?.src ?? ''}>
          <div className="code-markdown-image-preview-canvas">{preview?.src ? <img src={preview.src} alt={preview.name} draggable={false} /> : null}</div>
        </ZoomPanViewport>
      </div>
    </ModalShell>
  )
}
