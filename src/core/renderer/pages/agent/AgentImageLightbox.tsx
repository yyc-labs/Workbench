import { ImagePreviewLightbox } from '../../components/ImagePreviewLightbox'

export type AgentImagePreviewState = { src: string; name: string }

/** 图片附件查看：与 Markdown 图片预览共用灯箱（滚轮缩放、拖动平移、点空白关闭）。 */
export function AgentImageLightbox({ preview, onClose }: { preview: AgentImagePreviewState | null; onClose: () => void }) {
  return <ImagePreviewLightbox open={Boolean(preview)} onClose={onClose} src={preview?.src ?? ''} title={preview?.name ?? ''} baseZIndex={1240} />
}
