/** 本地 Agent 读取图片的格式边界：v1 只认 PNG / JPEG（nativeImage 跨平台可靠支持的格式）。 */
export type SupportedImageFormat = 'png' | 'jpeg'

export const MAX_SOURCE_IMAGE_BYTES = 12 * 1024 * 1024
/** 原图像素总量上限：先看文件头再解码，避免超大尺寸图片把主进程内存打满。 */
export const MAX_SOURCE_IMAGE_PIXELS = 32_000_000
export const MAX_OUTPUT_IMAGE_DIMENSION = 1_568
export const MAX_OUTPUT_IMAGE_BYTES = 2 * 1024 * 1024

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

const EXTENSION_FORMAT: Record<string, SupportedImageFormat> = {
  '.png': 'png',
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
}

export function imageFormatFromPath(filePath: string): SupportedImageFormat | null {
  const lower = filePath.toLowerCase()
  for (const [extension, format] of Object.entries(EXTENSION_FORMAT)) {
    if (lower.endsWith(extension)) return format
  }
  return null
}

export function mimeTypeForImageFormat(format: SupportedImageFormat): string {
  return format === 'png' ? 'image/png' : 'image/jpeg'
}

/** 只读文件头取尺寸：PNG 读 IHDR，JPEG 扫 SOF 段；不依赖完整解码。 */
export function inspectImageHeader(buffer: Buffer): { format: SupportedImageFormat; width: number; height: number } | null {
  if (buffer.length >= 24 && PNG_SIGNATURE.every((byte, index) => buffer[index] === byte) && buffer.toString('ascii', 12, 16) === 'IHDR') {
    const width = buffer.readUInt32BE(16)
    const height = buffer.readUInt32BE(20)
    return width > 0 && height > 0 ? { format: 'png', width, height } : null
  }
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = buffer[offset + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2
        continue
      }
      if (marker === 0xd9 || marker === 0xda) break
      const segmentLength = buffer.readUInt16BE(offset + 2)
      if (segmentLength < 2) return null
      // SOF0..SOF15（去掉 DHT/JPG/DAC 三个非 SOF 标记）
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = buffer.readUInt16BE(offset + 5)
        const width = buffer.readUInt16BE(offset + 7)
        return width > 0 && height > 0 ? { format: 'jpeg', width, height } : null
      }
      offset += 2 + segmentLength
    }
  }
  return null
}
