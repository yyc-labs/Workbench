import type { LocalAgentImageAttachment } from '../../../shared/localAgent/types'

/** 视觉模型建议的长边上限（Anthropic 1568px）；更大尺寸只会增加带宽与 token。 */
const MAX_DIMENSION = 1_568
/** IPC 载荷上限（约 3MB 二进制）；超限自动降到 JPEG 并缩小。 */
const MAX_DATA_URL_CHARS = 4_200_000
const SUPPORTED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])

export const MAX_AGENT_IMAGES = 4

function drawScaled(bitmap: ImageBitmap, width: number, height: number): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) return null
  context.drawImage(bitmap, 0, 0, width, height)
  return canvas
}

/** 渲染层预压缩：长边限制到 1568px；截图类 PNG 保真，其余转 JPEG，超限再降采样一次。 */
export async function compressImageForAgent(file: File): Promise<LocalAgentImageAttachment | null> {
  const sourceType = file.type === 'image/jpg' ? 'image/jpeg' : file.type
  if (!SUPPORTED_MIME.has(sourceType)) return null
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    return null
  }
  try {
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale))
    const height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = drawScaled(bitmap, width, height)
    if (!canvas) return null
    let mimeType = sourceType === 'image/png' ? 'image/png' : 'image/jpeg'
    let dataUrl = canvas.toDataURL(mimeType, 0.85)
    if (dataUrl.length > MAX_DATA_URL_CHARS && mimeType === 'image/png') {
      mimeType = 'image/jpeg'
      dataUrl = canvas.toDataURL('image/jpeg', 0.8)
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      const smallScale = Math.min(1, 1_024 / Math.max(width, height))
      const smaller = drawScaled(bitmap, Math.max(1, Math.round(width * smallScale)), Math.max(1, Math.round(height * smallScale)))
      if (!smaller) return null
      mimeType = 'image/jpeg'
      dataUrl = smaller.toDataURL('image/jpeg', 0.75)
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) return null
    return {
      id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name || `pasted-image-${Date.now()}.${mimeType === 'image/png' ? 'png' : 'jpg'}`,
      mimeType,
      width,
      height,
      dataUrl,
    }
  } finally {
    bitmap.close()
  }
}

/** 从剪贴板/拖拽事件里取出图片文件；优先用 files，只有它为空时才回退 items（截图常只出现在 items 里）。 */
export function imageFilesFromDataTransfer(data: DataTransfer | null): File[] {
  if (!data) return []
  const files: File[] = []
  const seen = new Set<string>()
  const push = (file: File | null) => {
    if (!file || !SUPPORTED_MIME.has(file.type === 'image/jpg' ? 'image/jpeg' : file.type)) return
    // 同一张图在 files 与 items 里名字/大小/类型一致，但 lastModified 可能不同：不按时间去重，否则 Windows 截图会粘成两张。
    const key = `${file.type}\u0000${file.size}\u0000${file.name}`
    if (seen.has(key)) return
    seen.add(key)
    files.push(file)
  }
  for (const file of Array.from(data.files)) push(file)
  // Chromium 把剪贴板里的同一张图同时放进 files 和 items；files 有内容时不再扫 items，避免重复附件。
  if (files.length === 0) {
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
      push(item.getAsFile())
    }
  }
  return files
}
