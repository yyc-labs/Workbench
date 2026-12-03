import { nativeImage, type NativeImage } from 'electron'
import { inspectImageHeader, MAX_OUTPUT_IMAGE_BYTES, MAX_OUTPUT_IMAGE_DIMENSION, MAX_SOURCE_IMAGE_BYTES, mimeTypeForImageFormat, type SupportedImageFormat } from './image-format'

export interface NormalizedImage {
  buffer: Buffer
  mimeType: string
  width?: number
  height?: number
  /** false 表示未超限，原字节未改动。 */
  changed: boolean
}

export function decodeImageDataUrl(dataUrl: string): { mimeType: string; buffer: Buffer } {
  const match = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl)
  if (!match) throw new Error('Invalid image data URL.')
  const buffer = Buffer.from(match[2], 'base64')
  if (buffer.byteLength > MAX_SOURCE_IMAGE_BYTES) throw new Error('Image attachment is too large.')
  return { mimeType: match[1], buffer }
}

export function resizeToFit(image: NativeImage, maxEdge: number): NativeImage {
  const size = image.getSize()
  const scale = Math.min(1, maxEdge / Math.max(size.width, size.height))
  if (scale >= 1) return image
  return image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' })
}

/** 把已缩到长边上限的图片压进输出预算：截图优先保 PNG，仍超限依次转 JPEG、再降到 1024。 */
export function encodeImageWithinBudget(image: NativeImage, format: SupportedImageFormat | null): { buffer: Buffer; mimeType: string; width: number; height: number } | null {
  let current = image
  let mimeType = format ? mimeTypeForImageFormat(format) : 'image/jpeg'
  let output = format === 'png' ? current.toPNG() : current.toJPEG(85)
  if (output.byteLength > MAX_OUTPUT_IMAGE_BYTES && format === 'png') {
    mimeType = 'image/jpeg'
    output = current.toJPEG(82)
  }
  if (output.byteLength > MAX_OUTPUT_IMAGE_BYTES) {
    current = resizeToFit(current, 1_024)
    mimeType = 'image/jpeg'
    output = current.toJPEG(75)
  }
  if (output.byteLength > MAX_OUTPUT_IMAGE_BYTES) return null
  const size = current.getSize()
  return { buffer: output, mimeType, width: size.width, height: size.height }
}

/**
 * 用户图片附件的发送前归一化：只在长边或字节超限时重编码，未超限保持原字节。
 * 档位与 read_image 一致（1568 长边 / 2MB），避免大截图被上游按 413/超时拒绝。
 */
export function normalizeImageForModel(input: { buffer: Buffer; mimeType: string; width?: number; height?: number }): NormalizedImage {
  const header = inspectImageHeader(input.buffer)
  const width = header?.width ?? input.width
  const height = header?.height ?? input.height
  const overDimension = width !== undefined && height !== undefined && Math.max(width, height) > MAX_OUTPUT_IMAGE_DIMENSION
  if (!overDimension && input.buffer.byteLength <= MAX_OUTPUT_IMAGE_BYTES) {
    return { buffer: input.buffer, mimeType: input.mimeType, changed: false }
  }
  const image = nativeImage.createFromBuffer(input.buffer)
  if (image.isEmpty()) throw new Error('Image attachment could not be decoded.')
  const encoded = encodeImageWithinBudget(resizeToFit(image, MAX_OUTPUT_IMAGE_DIMENSION), header?.format ?? null)
  if (!encoded) throw new Error('Image is still too large after compression.')
  return { ...encoded, changed: true }
}
