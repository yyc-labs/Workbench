#!/usr/bin/env node
/**
 * 从 icon/Y.png（透明底渐变 Y）生成手机端品牌素材：
 * - iOS：AppIcon-512@2x.png 1024 纯白不透明（App Store 不接受透明通道）与启动页
 * - Android：ic_launcher / ic_launcher_round（48–192）、自适应前景（108–432）
 *   与启动页 logo（启动页背景是 drawable/splash.xml 的 layer-list，logo 按 dp 居中不拉伸）
 *
 * 源图是同一枚桌面图标的美术，重跑结果确定；换源图后重跑并提交产物。
 * 用法：node script/mobile-icons/build.mjs [--probe]
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 as zlibCrc32, deflateSync, inflateSync } from 'node:zlib'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sourcePath = path.join(repoRoot, 'icon', 'Y.png')
const androidRes = path.join(repoRoot, 'mobile/android/app/src/main/res')
const iosIcon = path.join(repoRoot, 'mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')
const iosSplashDir = path.join(repoRoot, 'mobile/ios/App/App/Assets.xcassets/Splash.imageset')

/** 低于该 alpha 的像素视为压缩噪点，不参与包围盒与采样。 */
const ALPHA_MIN = 16
/** 源图带黑色噪点：Y 本体是饱和渐变，最大通道低于该值的像素一律丢弃。 */
const BRIGHT_MIN = 48
/** 连通域只取实心主干，边缘一圈半透明噪点靠重采样重新生成抗锯齿。 */
const SOLID_ALPHA = 128
/** 普通图标里 Y 的外接框占画布比例；与桌面图标观感对齐，同时给圆角安全区留余量。 */
const CONTENT_RATIO = 0.86
/** 圆形 legacy 图标在圆形遮罩下的安全占比。 */
const ROUND_RATIO = 0.84
/** 自适应图标前景占可见区（中央 72dp）的比例，换算到 108dp 画布。 */
const ADAPTIVE_RATIO = 0.84
/** 缩放到圆形遮罩内的安全系数（留约 1.5% 余量）。 */
const CIRCLE_SAFE = 0.985
const BG = [255, 255, 255]
/** 启动页 logo：108dp 画布内 Y 占 93%（约 100dp），由 layer-list 居中摆放，不随屏幕比例拉伸。 */
const SPLASH_LOGO_DP = 108
const SPLASH_LOGO_RATIO = 0.93
const SPLASH_LOGO_DENSITIES = [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4],
]
/** iOS 启动页为 2732 方图，被 aspectFill 放大后 Y 约占短边 26%。 */
const IOS_SPLASH_RATIO = 0.13
const IOS_SPLASHES = ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']
const DENSITIES = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432],
]

// ---------------------------------------------------------------- PNG 解码

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png')
  let pos = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + len
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`unsupported png: depth=${bitDepth} color=${colorType} interlace=${interlace}`)
  }
  const channels = colorType === 6 ? 4 : 3
  const stride = width * channels
  const raw = inflateSync(Buffer.concat(idat))
  const px = Buffer.alloc(stride * height)
  let prev = Buffer.alloc(stride)
  let rp = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rp]
    rp += 1
    const row = px.subarray(y * stride, (y + 1) * stride)
    raw.copy(row, 0, rp, rp + stride)
    rp += stride
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? row[i - channels] : 0
      const b = prev[i]
      const c = i >= channels ? prev[i - channels] : 0
      switch (filter) {
        case 0:
          break
        case 1:
          row[i] = (row[i] + a) & 255
          break
        case 2:
          row[i] = (row[i] + b) & 255
          break
        case 3:
          row[i] = (row[i] + ((a + b) >> 1)) & 255
          break
        case 4:
          row[i] = (row[i] + paeth(a, b, c)) & 255
          break
        default:
          throw new Error(`bad filter ${filter}`)
      }
    }
    prev = row
  }
  const rgba = Buffer.alloc(width * height * 4)
  if (channels === 4) {
    px.copy(rgba)
  } else {
    for (let i = 0, j = 0; i < px.length; i += 3, j += 4) {
      rgba[j] = px[i]
      rgba[j + 1] = px[i + 1]
      rgba[j + 2] = px[i + 2]
      rgba[j + 3] = 255
    }
  }
  return { width, height, data: rgba }
}

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

// ---------------------------------------------------------------- PNG 编码

const crcTable = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'ascii')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

function encodePng(width, height, channels, pixels) {
  const stride = width * channels
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = channels === 4 ? 6 : 2
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]
  return Buffer.concat(chunks)
}

/**
 * 用 Node 内置 crc32 独立复核产物：块 CRC、IHDR 尺寸格式、IDAT 解压长度、IEND 收尾。
 * 编码器自身写错（像桌面 ico 的 BMP 掩码/头部错位）时必须在这里直接抛错。
 */
function verifyPng(buf, width, height, channels) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('bad signature')
  let pos = 8
  let sawIhdr = false
  let sawIend = false
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    if (buf.readUInt32BE(pos + 8 + len) !== zlibCrc32(buf.subarray(pos + 4, pos + 8 + len))) {
      throw new Error(`bad chunk crc: ${type}`)
    }
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      if (sawIhdr || data.readUInt32BE(0) !== width || data.readUInt32BE(4) !== height) {
        throw new Error('bad IHDR size')
      }
      if (data[8] !== 8 || data[9] !== (channels === 4 ? 6 : 2) || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('bad IHDR format')
      }
      sawIhdr = true
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      if (len !== 0 || pos + 12 !== buf.length) throw new Error('bad IEND')
      sawIend = true
    }
    pos += 12 + len
  }
  if (!sawIhdr || !sawIend) throw new Error('missing IHDR/IEND')
  if (inflateSync(Buffer.concat(idat)).length !== (width * channels + 1) * height) {
    throw new Error('bad image data length')
  }
}

function writeIcon(file, width, height, channels, pixels) {
  const buf = encodePng(width, height, channels, pixels)
  verifyPng(buf, width, height, channels)
  writeFileSync(file, buf)
  return buf
}

// ---------------------------------------------------------------- 取 Y 本体

/**
 * 源图带黑色/彩色噪点，直接按 alpha 求包围盒会把 Y 算小算偏。
 * 用「亮度过滤 + 最大连通域」得到 Y 本体掩码与包围盒。
 */
function extractGlyph({ width, height, data }) {
  const total = width * height
  const candidate = new Uint8Array(total)
  for (let i = 0; i < total; i += 1) {
    const o = i * 4
    if (data[o + 3] >= SOLID_ALPHA && Math.max(data[o], data[o + 1], data[o + 2]) >= BRIGHT_MIN) {
      candidate[i] = 1
    }
  }
  const stack = new Int32Array(total)
  const visited = new Uint8Array(total)
  let bestSeed = -1
  let bestArea = 0
  for (let start = 0; start < total; start += 1) {
    if (!candidate[start] || visited[start]) continue
    let top = 0
    stack[top++] = start
    visited[start] = 1
    let area = 0
    while (top > 0) {
      const i = stack[--top]
      area += 1
      const x = i % width
      const below = i + width
      if (x > 0 && candidate[i - 1] && !visited[i - 1]) {
        visited[i - 1] = 1
        stack[top++] = i - 1
      }
      if (x + 1 < width && candidate[i + 1] && !visited[i + 1]) {
        visited[i + 1] = 1
        stack[top++] = i + 1
      }
      if (i >= width && candidate[i - width] && !visited[i - width]) {
        visited[i - width] = 1
        stack[top++] = i - width
      }
      if (below < total && candidate[below] && !visited[below]) {
        visited[below] = 1
        stack[top++] = below
      }
    }
    if (area > bestArea) {
      bestArea = area
      bestSeed = start
    }
  }
  if (bestSeed < 0) throw new Error('no glyph found in source icon')
  const mask = new Uint8Array(total)
  let top = 0
  stack[top++] = bestSeed
  mask[bestSeed] = 1
  let x0 = width
  let y0 = height
  let x1 = -1
  let y1 = -1
  while (top > 0) {
    const i = stack[--top]
    const x = i % width
    const y = (i - x) / width
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
    const below = i + width
    if (x > 0 && candidate[i - 1] && !mask[i - 1]) {
      mask[i - 1] = 1
      stack[top++] = i - 1
    }
    if (x + 1 < width && candidate[i + 1] && !mask[i + 1]) {
      mask[i + 1] = 1
      stack[top++] = i + 1
    }
    if (i >= width && candidate[i - width] && !mask[i - width]) {
      mask[i - width] = 1
      stack[top++] = i - width
    }
    if (below < total && candidate[below] && !mask[below]) {
      mask[below] = 1
      stack[top++] = below
    }
  }
  let maxRadius = 0
  for (let y = y0; y < y1; y += 1) {
    const rowBase = y * width
    for (let x = x0; x < x1; x += 1) {
      if (!mask[rowBase + x]) continue
      const dx = x + 0.5 - (x0 + x1) / 2
      const dy = y + 0.5 - (y0 + y1) / 2
      const dist = Math.hypot(dx, dy)
      if (dist > maxRadius) maxRadius = dist
    }
  }
  return { mask, bbox: { x0, y0, x1: x1 + 1, y1: y1 + 1 }, area: bestArea, maxRadius }
}

// ---------------------------------------------------------------- 渲染

/**
 * 面积平均重采样，alpha 按预乘累计，避免透明像素的 RGB 渗色。
 * mode: 'opaque' 白底 RGB | 'alpha' 透明 RGBA | 'round' 白底圆形遮罩 RGBA
 */
function render(src, glyph, width, height, contentRatio, mode) {
  const { width: sw, data } = src
  const { mask, bbox } = glyph
  const bw = bbox.x1 - bbox.x0
  const bh = bbox.y1 - bbox.y0
  const scale = (Math.min(width, height) * contentRatio) / Math.max(bw, bh)
  const destX = (width - bw * scale) / 2
  const destY = (height - bh * scale) / 2
  const channels = mode === 'opaque' ? 3 : 4
  const out = Buffer.alloc(width * height * channels)
  const cx = width / 2
  const cy = height / 2
  const radius = Math.min(width, height) / 2

  for (let dy = 0; dy < height; dy += 1) {
    const syA = bbox.y0 + (dy - destY) / scale
    const syB = bbox.y0 + (dy + 1 - destY) / scale
    const iy0 = Math.max(bbox.y0, Math.floor(syA))
    const iy1 = Math.min(bbox.y1, Math.ceil(syB))
    for (let dx = 0; dx < width; dx += 1) {
      const sxA = bbox.x0 + (dx - destX) / scale
      const sxB = bbox.x0 + (dx + 1 - destX) / scale
      const ix0 = Math.max(bbox.x0, Math.floor(sxA))
      const ix1 = Math.min(bbox.x1, Math.ceil(sxB))
      let massA = 0
      let massR = 0
      let massG = 0
      let massB = 0
      if (ix1 > ix0 && iy1 > iy0) {
        for (let iy = iy0; iy < iy1; iy += 1) {
          const oy = Math.min(syB, iy + 1) - Math.max(syA, iy)
          if (oy <= 0) continue
          const rowBase = iy * sw * 4
          for (let ix = ix0; ix < ix1; ix += 1) {
            const ox = Math.min(sxB, ix + 1) - Math.max(sxA, ix)
            if (ox <= 0) continue
            const idx = rowBase + ix * 4
            if (!mask[iy * sw + ix]) continue
            const a = data[idx + 3]
            if (a < ALPHA_MIN) continue
            const w = ox * oy
            const af = (a / 255) * w
            massA += af
            massR += data[idx] * af
            massG += data[idx + 1] * af
            massB += data[idx + 2] * af
          }
        }
      }
      const area = (sxB - sxA) * (syB - syA)
      const alpha = massA / area
      const o = (dy * width + dx) * channels
      if (mode === 'opaque') {
        out[o] = Math.round((massR + BG[0] * (area - massA)) / area)
        out[o + 1] = Math.round((massG + BG[1] * (area - massA)) / area)
        out[o + 2] = Math.round((massB + BG[2] * (area - massA)) / area)
        continue
      }
      let r = 0
      let g = 0
      let b = 0
      if (massA > 0) {
        r = massR / massA
        g = massG / massA
        b = massB / massA
      }
      if (mode === 'round') {
        const dist = Math.hypot(dx + 0.5 - cx, dy + 0.5 - cy)
        const cover = Math.min(1, Math.max(0, radius + 0.5 - dist))
        out[o] = Math.round(massR / area + (1 - alpha) * BG[0])
        out[o + 1] = Math.round(massG / area + (1 - alpha) * BG[1])
        out[o + 2] = Math.round(massB / area + (1 - alpha) * BG[2])
        out[o + 3] = Math.round(cover * 255)
      } else {
        out[o] = Math.round(r)
        out[o + 1] = Math.round(g)
        out[o + 2] = Math.round(b)
        out[o + 3] = Math.round(alpha * 255)
      }
    }
  }
  return out
}

// ---------------------------------------------------------------- 入口

const src = decodePng(readFileSync(sourcePath))
const glyph = extractGlyph(src)
const bboxMax = Math.max(glyph.bbox.x1 - glyph.bbox.x0, glyph.bbox.y1 - glyph.bbox.y0)
/** 把外接框缩到圆形可见区之内（visible 为可见直径占画布比例）。 */
const fitCircle = (visible) => (CIRCLE_SAFE * (visible / 2) * bboxMax) / glyph.maxRadius
const adaptiveContent = Math.min((ADAPTIVE_RATIO * 72) / 108, fitCircle(72 / 108))
const roundContent = Math.min(ROUND_RATIO, fitCircle(1))
if (process.argv.includes('--probe')) {
  console.log('glyph bbox:', JSON.stringify(glyph.bbox), 'area:', glyph.area, 'maxRadius:', glyph.maxRadius.toFixed(1))
  console.log('adaptive content:', adaptiveContent.toFixed(4), 'round content:', roundContent.toFixed(4))
  process.exit(0)
}
if (src.width !== src.height) throw new Error('source icon must be square')

writeIcon(iosIcon, 1024, 1024, 3, render(src, glyph, 1024, 1024, CONTENT_RATIO, 'opaque'))
console.log(`ios: ${path.relative(repoRoot, iosIcon)}`)

for (const [density, size, fgSize] of DENSITIES) {
  const dir = path.join(androidRes, `mipmap-${density}`)
  const outputs = [
    ['ic_launcher.png', size, 3, render(src, glyph, size, size, CONTENT_RATIO, 'opaque')],
    ['ic_launcher_round.png', size, 4, render(src, glyph, size, size, roundContent, 'round')],
    ['ic_launcher_foreground.png', fgSize, 4, render(src, glyph, fgSize, fgSize, adaptiveContent, 'alpha')],
  ]
  for (const [name, outSize, channels, pixels] of outputs) {
    const buf = writeIcon(path.join(dir, name), outSize, outSize, channels, pixels)
    console.log(`android: mipmap-${density}/${name} (${buf.length} bytes)`)
  }
}

for (const [density, scale] of SPLASH_LOGO_DENSITIES) {
  const px = Math.round(SPLASH_LOGO_DP * scale)
  const dir = path.join(androidRes, `drawable-${density}`)
  mkdirSync(dir, { recursive: true })
  const buf = writeIcon(path.join(dir, 'splash_logo.png'), px, px, 4, render(src, glyph, px, px, SPLASH_LOGO_RATIO, 'alpha'))
  console.log(`android splash logo: drawable-${density}/splash_logo.png ${px}x${px} (${buf.length} bytes)`)
}

const iosSplash = render(src, glyph, 2732, 2732, IOS_SPLASH_RATIO, 'opaque')
for (const name of IOS_SPLASHES) {
  writeIcon(path.join(iosSplashDir, name), 2732, 2732, 3, iosSplash)
  console.log(`ios splash: ${name}`)
}
