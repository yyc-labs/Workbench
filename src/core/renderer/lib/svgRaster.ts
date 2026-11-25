export const MAX_SVG_RASTER_EDGE = 4096
// Copying at 1x looks blurry: svgs often declare tiny sizes or percentages
// (which lay out at the ~300x150 default object size). Vectors re-rasterize
// sharply when drawn larger, so aim for a generous long edge.
const MIN_SVG_RASTER_LONG_EDGE = 2048

export function decodeSvgSourceTextFromDataUrl(src: string): string | null {
  if (!/^data:image\/svg/i.test(src)) return null
  try {
    const commaIndex = src.indexOf(',')
    const body = src.slice(commaIndex + 1)
    if (/;base64/i.test(src.slice(0, commaIndex))) {
      const bytes = Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0))
      return new TextDecoder('utf-8').decode(bytes)
    }
    return decodeURIComponent(body)
  } catch {
    return null
  }
}

function resolveSvgRasterSize(image: HTMLImageElement, sourceText: string | null): { width: number; height: number } {
  const declared = sourceText ? parseDeclaredSvgSize(sourceText) : null
  if (declared) return declared
  if (image.naturalWidth > 0 && image.naturalHeight > 0) {
    return { width: image.naturalWidth, height: image.naturalHeight }
  }
  return { width: 1024, height: 1024 }
}

function parseDeclaredSvgSize(sourceText: string): { width: number; height: number } | null {
  try {
    const root = new DOMParser().parseFromString(sourceText, 'image/svg+xml').documentElement
    if (!root || root.tagName.toLowerCase() !== 'svg') return null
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
    return null
  } catch {
    return null
  }
}

export async function rasterizeSvgToPngBase64(src: string, sourceText: string | null): Promise<string> {
  const image = new Image()
  image.src = src
  await image.decode()

  const natural = resolveSvgRasterSize(image, sourceText)
  const longestEdge = Math.max(natural.width, natural.height)
  // Upsample small vectors toward the target long edge (never past the cap)
  // and clamp oversized ones down; both keep the source aspect ratio.
  const scale = Math.min(MAX_SVG_RASTER_EDGE / longestEdge, Math.max(1, MIN_SVG_RASTER_LONG_EDGE / longestEdge))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(natural.width * scale))
  canvas.height = Math.max(1, Math.round(natural.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D context unavailable')
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png').split(',')[1] ?? ''
}
