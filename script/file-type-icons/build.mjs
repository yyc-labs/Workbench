#!/usr/bin/env node
/**
 * 生成 Windows / Linux 文件类型系统图标：icon/file-types/<family>.ico + manifest.json。
 *
 * 为什么需要它：这些后缀只登记为「打开方式」候选、没有默认程序，Windows 会把最近用过
 * 的程序预选成默认；用户点「始终」之后本应用就成了真正的默认打开方式，此时若 ProgID 的
 * DefaultIcon 还指向 exe 自身的 Y 图标，js / json / png / mp4 在资源管理器里会长成同一个样子。
 *
 * 其余类型的图形不重新设计一套：纸面 + 图元几何来自 src/core/shared/fileTypeIconShapes.ts，
 * 「后缀 → (glyph, label, 品牌色 token)」来自 src/core/renderer/lib/fileIcon.ts 的 resolveFileIcon，
 * 十六进制色来自 theme.css 的 :root（浅色那组：纸面恒为中性浅色，压深的品牌色在浅/深桌面上都够对比）。
 *
 * 例外：md / yscene 是我们自己的格式，图标用设计稿定稿（icon/file-types/src/<族>.ico），
 * 这类族不走 SVG 合成，脚本只按 --sizes 从原稿取档重新打包（见 ARTWORK_FAMILIES）。
 *
 * 用法：
 *   node script/file-type-icons/build.mjs [--preview] [--browser <path>] [--sizes 16,24,32,48,256]
 * 产物是确定性的，改设计后重跑一次并把 .ico 一起提交。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { loadTsModule } from '../../test/helpers/load-ts-module.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const outDir = path.join(repoRoot, 'icon', 'file-types')
/** 定稿美术的存放处（按族名命名），和生成产物分开，避免被下一轮重画覆盖。 */
const artworkDir = path.join(outDir, 'src')
const DEFAULT_SIZES = [16, 24, 32, 48, 256]
/** ≤ 该尺寸的条目用 32-bit BMP 封装（兼容性最好），更大的用 PNG 封装。 */
const BMP_MAX_SIZE = 48

// ---------------------------------------------------------------- 设计数据

const { resolveFileIcon } = loadTsModule('src/core/renderer/lib/fileIcon.ts')
const { FILE_DOC_BODY_PATH, FILE_DOC_FOLD_PATH, FILE_ICON_SHAPES, FILE_ICON_SHAPE_TRANSFORM } = loadTsModule('src/core/shared/fileTypeIconShapes.ts')
const { INSTALLER_DEFAULT_EXTENSIONS, OPEN_WITH_ONLY_EXTENSIONS } = loadTsModule('src/core/electron/main/file-preview/fileAssociationRepair.ts')

/**
 * 族文件名的可读映射：键是 token（同一 token 下出现不同 glyph 时用 `token.glyph`）。
 * 没有列到的 token 直接用 token 本身。
 */
const FAMILY_NAMES = {
  py: 'python',
  rb: 'ruby',
  cs: 'csharp',
  js: 'js',
  img: 'image',
  txt: 'text',
  xls: 'table',
  md: 'markdown',
  sh: 'shell',
  ps: 'powershell',
  'make.terminal': 'batch',
  'make.sliders': 'config',
  kt: 'kotlin',
  swift: 'swift',
  sql: 'sql',
}

// ---------------------------------------------------------------- 族派生

function parseArgs(argv) {
  const args = { preview: false, browser: undefined, sizes: DEFAULT_SIZES }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--preview') args.preview = true
    else if (token === '--browser') args.browser = argv[++i]
    else if (token === '--sizes')
      args.sizes = argv[++i]
        .split(',')
        .map((value) => Number(value.trim()))
        .filter(Boolean)
  }
  return args
}

function colorTokenOf(spec) {
  const matched = /^var\(--file-([a-z0-9-]+)\)$/.exec(spec.color)
  if (!matched) throw new Error(`图标色不是 --file-* token：${spec.color}`)
  return matched[1]
}

/** token 相同的后缀归为一族；同 token 下 glyph 不同则拆族（形状差异比文字差异显眼）。 */
function buildFamilies(extensions) {
  const byId = new Map()
  // 兜底族始终存在：注册表遇到未识别后缀时指向它，不能留空图标。
  byId.set('default.lines', { id: 'default.lines', token: 'default', glyph: 'lines', label: undefined, extensions: [] })
  for (const ext of [...extensions].sort()) {
    const spec = resolveFileIcon(`file.${ext}`)
    const token = colorTokenOf(spec)
    const id = `${token}.${spec.glyph}`
    const family = byId.get(id) ?? { id, token, glyph: spec.glyph, label: spec.label, labelEnforcedBy: null, extensions: [] }
    family.extensions.push(ext)
    if (!family.labelEnforcedBy && spec.label) {
      family.label = spec.label
      family.labelEnforcedBy = ext
    }
    byId.set(id, family)
  }
  return [...byId.values()].map((family) => ({ ...family, name: FAMILY_NAMES[family.id] ?? FAMILY_NAMES[family.token] ?? family.token })).sort((a, b) => a.name.localeCompare(b.name))
}

function readThemeBlock() {
  const css = readFileSync(path.join(repoRoot, 'src/core/renderer/styles/parts/theme.css'), 'utf8')
  // 浅色 token 在 Tailwind 的 @theme 块里（`:root` 是后面的补充块）；深色是 [data-theme='dark']，
  // 系统图标不跟随主题，只取浅色这组（纸面恒为中性浅色，压深的品牌色在两种桌面上都够对比）。
  const start = css.search(/@theme|:root/)
  const open = css.indexOf('{', start)
  if (start < 0 || open < 0) throw new Error('未能从 theme.css 定位 @theme/:root 块')
  // 按花括号配平取正文：块里可能有嵌套选择器，用非贪婪正则会截断。
  let depth = 0
  let end = open
  for (; end < css.length; end += 1) {
    if (css[end] === '{') depth += 1
    else if (css[end] === '}') {
      depth -= 1
      if (depth === 0) break
    }
  }
  return css.slice(open, end)
}

function parseFileColors() {
  const colors = new Map()
  for (const [, token, hex] of readThemeBlock().matchAll(/--file-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})/g)) {
    colors.set(token, hex)
  }
  return colors
}

// ---------------------------------------------------------------- SVG 合成

const PAPER_FILL = '#f7f7f9'
const PAPER_STROKE = '#7c7c86'
const PAPER_STROKE_WIDTH = 0.8

function shapeMarkup(primitives) {
  return primitives
    .map((primitive) => {
      if (primitive.t === 'circle') return `<circle cx="${primitive.cx}" cy="${primitive.cy}" r="${primitive.r}"/>`
      if (primitive.t === 'rect') return `<rect x="${primitive.x}" y="${primitive.y}" width="${primitive.w}" height="${primitive.h}" rx="${primitive.rx ?? 0}"/>`
      if (primitive.t === 'ellipse') return `<ellipse cx="${primitive.cx}" cy="${primitive.cy}" rx="${primitive.rx}" ry="${primitive.ry}"/>`
      return `<path d="${primitive.d}"/>`
    })
    .join('')
}

/**
 * 徽标摆位：纸面内部的光学中心略偏左下（右上被折角占用）。
 * scale 比应用内（1.8）小，因为图元要收进纸面里；strokeWidth 按 scale 反算，
 * 让实际线宽落在 16 网格的 1.15 左右 —— 再细在 16px 档就看不见了。
 * maxLetterWidth 是字标可用的宽度（纸面内宽 9.0 再各留 0.7 边距）。
 */
const SHELL_MARK = { x: 7.2, y: 9.1, scale: 1.35, strokeWidth: 0.85, letterSpacing: -0.25, maxLetterWidth: 7.6, minFontSize: 3.6 }

const baseLetterFontSize = (label) => (label.length >= 3 ? 5.2 : label.length === 2 ? 6.6 : 8.2)

function letterMarkup(label, color, fontSize) {
  return `<text x="${SHELL_MARK.x}" y="${SHELL_MARK.y}" text-anchor="middle" dominant-baseline="central" font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="${color}" letter-spacing="${SHELL_MARK.letterSpacing}">${label}</text>`
}

/**
 * 「纸面 + 两条横线」在应用内 16px 列表里靠颜色区分就够了，放到桌面上完全看不出是什么类型，
 * 所以这几个文档族在系统图标里改用大写缩写。
 */
const SHELL_LETTER_OVERRIDES = { markdown: 'MD', pdf: 'PDF', text: 'TXT' }

function familyLetterLabel(family) {
  if (SHELL_LETTER_OVERRIDES[family.name]) return SHELL_LETTER_OVERRIDES[family.name]
  return family.glyph === 'letter' ? (family.label ?? '') : ''
}

/**
 * 按字体度量把字标缩进纸面：M/D/W/G 这类宽字形用统一字号会顶出纸边（'SW'、'GO' 尤其明显）。
 * 字号在 16 网格里就是用户单位，所以按「宽度/字号」比例反解，等比缩、不压扁字形。
 */
function fitLetterFontSize(label, ratio) {
  const base = baseLetterFontSize(label)
  if (!ratio || label.length === 0) return base
  const available = SHELL_MARK.maxLetterWidth - SHELL_MARK.letterSpacing * (label.length - 1)
  return Math.max(SHELL_MARK.minFontSize, Math.min(base, available / ratio))
}

/**
 * 符号类标记（大括号、井号、播放三角、波形、终端、钥匙…）本身就是完整图形，套进纸面反而两头不占：
 * 图形被压小，纸面又抢走辨识度。只有文字缩写和文档横线需要纸面托底。
 */
const isPaperlessGlyph = (family) => !familyLetterLabel(family) && family.glyph !== 'lines'

/** 脱离纸面后图形放大到接近满格：最宽的 bezier 约 6.4x6.0 单位，1.85 倍后 11.8x11.1，四周仍留 ~2 单位。 */
const STANDALONE_MARK = { x: 8, y: 8.4, scale: 1.85, strokeWidth: 0.7 }

function markMarkup(family, color, letterFontSize, paperless) {
  const { center } = FILE_ICON_SHAPE_TRANSFORM
  const label = familyLetterLabel(family)
  if (label) return letterMarkup(label, color, letterFontSize)
  // lines 的坐标本就按纸面内部设计，放大后会画到纸外面。
  if (family.glyph === 'lines') {
    return `<g stroke="${color}" stroke-width="1" stroke-linecap="round" fill="none">${shapeMarkup(FILE_ICON_SHAPES.lines)}</g>`
  }
  const geometry = paperless ? STANDALONE_MARK : SHELL_MARK
  return `<g transform="translate(${geometry.x} ${geometry.y}) scale(${geometry.scale}) translate(-${center[0]} -${center[1]})" stroke="${color}" stroke-width="${geometry.strokeWidth}" stroke-linecap="round" stroke-linejoin="round" fill="none">${shapeMarkup(FILE_ICON_SHAPES[family.glyph])}</g>`
}

/**
 * 纸面在 16 网格里只占 9x12，四周留白是按应用内 16px 列表设计的；系统图标要放大到接近满格，
 * 否则 16px 档只剩一小团淡轮廓。以纸面中心 (7.3, 8.2) 为基准整体放大，徽标跟着一起缩放。
 */
const PAPER_CENTER = [7.3, 8.2]
const PAPER_SCALE = 1.22
const PAPER_TRANSFORM = `translate(8 8) scale(${PAPER_SCALE}) translate(-${PAPER_CENTER[0]} -${PAPER_CENTER[1]})`

/**
 * 安装器注册为默认打开方式的自有格式（md / yscene）改用设计稿定稿美术：多层投影、折角渐变、
 * 角标底板这几档细节用 SVG 反推成本太高，而且定稿是逐档调过版的成品。
 * 其余类型族仍走下面的中性纸面 + 品牌色标记合成。
 */
const ARTWORK_FAMILIES = new Set(['markdown', 'yscene'])

/** 16x16 网格：符号类直接画在透明底上；文字缩写与文档横线垫一层中性纸面，四周留 ~1px 透明边距。 */
function iconSvg(family, color, size, letterFontSize) {
  const paperless = isPaperlessGlyph(family)
  if (paperless) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">
  ${markMarkup(family, color, letterFontSize, true)}
</svg>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 16 16">
  <g transform="${PAPER_TRANSFORM}">
    <path d="${FILE_DOC_BODY_PATH}" fill="${PAPER_FILL}" stroke="${PAPER_STROKE}" stroke-width="${PAPER_STROKE_WIDTH}" stroke-linejoin="round"/>
    <path d="${FILE_DOC_FOLD_PATH}" fill="none" stroke="${PAPER_STROKE}" stroke-width="${PAPER_STROKE_WIDTH}" stroke-linecap="round" stroke-linejoin="round"/>
    ${markMarkup(family, color, letterFontSize, false)}
  </g>
</svg>`
}

// ---------------------------------------------------------------- PNG 解码（Chrome 截图 → RGBA）

function decodePngToRgba(png) {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG 数据')
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idat = []
  while (offset < png.length) {
    const length = png.readUInt32BE(offset)
    const type = png.toString('latin1', offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      if (data[12] !== 0) throw new Error('暂不支持隔行 PNG')
    } else if (type === 'IDAT') idat.push(data)
    else if (type === 'IEND') break
    offset += 12 + length
  }
  if (bitDepth !== 8) throw new Error(`暂不支持 ${bitDepth} 位 PNG`)
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  if (!channels) throw new Error(`暂不支持 colorType=${colorType}`)
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const pixels = Buffer.alloc(width * height * 4)
  const previous = Buffer.alloc(stride)
  const current = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    raw.copy(current, 0, y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    if (filter === 1) {
      for (let x = channels; x < stride; x += 1) current[x] = (current[x] + current[x - channels]) & 0xff
    } else if (filter === 2) {
      for (let x = 0; x < stride; x += 1) current[x] = (current[x] + previous[x]) & 0xff
    } else if (filter === 3) {
      for (let x = 0; x < stride; x += 1) current[x] = (current[x] + (((x < channels ? 0 : current[x - channels]) + previous[x]) >> 1)) & 0xff
    } else if (filter === 4) {
      for (let x = 0; x < stride; x += 1) {
        const a = x < channels ? 0 : current[x - channels]
        const b = previous[x]
        const c = x < channels ? 0 : previous[x - channels]
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        const predict = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        current[x] = (current[x] + predict) & 0xff
      }
    } else if (filter !== 0) throw new Error(`暂不支持 PNG filter=${filter}`)
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4
      if (channels === 4) current.copy(pixels, target, x * 4, x * 4 + 4)
      else if (channels === 3) {
        pixels[target] = current[x * 3]
        pixels[target + 1] = current[x * 3 + 1]
        pixels[target + 2] = current[x * 3 + 2]
        pixels[target + 3] = 255
      } else {
        pixels[target] = current[x]
        pixels[target + 1] = current[x]
        pixels[target + 2] = current[x]
        pixels[target + 3] = 255
      }
    }
    current.copy(previous)
  }
  return { width, height, pixels }
}

// ---------------------------------------------------------------- ICO 封装

/** 32-bit BGRA 自底向上 + 1-bit AND 掩码。 */
function encodeBmpEntry({ width, height, pixels }) {
  const maskRowBytes = Math.ceil(width / 32) * 4
  const body = Buffer.alloc(width * height * 4 + maskRowBytes * height)
  const dib = Buffer.alloc(40)
  dib.writeUInt32LE(40, 0)
  dib.writeInt32LE(width, 4)
  dib.writeInt32LE(height * 2, 8)
  dib.writeUInt16LE(1, 12)
  dib.writeUInt16LE(32, 14)
  dib.writeUInt32LE(width * height * 4 + maskRowBytes * height, 16)
  for (let y = 0; y < height; y += 1) {
    const sourceRow = (height - 1 - y) * width * 4
    // body 只装像素 + AND 掩码，DIB 头由下面的 concat 前置；这里再 +40 会让像素整体错位 10 个像素。
    const targetRow = y * width * 4
    for (let x = 0; x < width; x += 1) {
      const source = sourceRow + x * 4
      const target = targetRow + x * 4
      body[target] = pixels[source + 2]
      body[target + 1] = pixels[source + 1]
      body[target + 2] = pixels[source]
      body[target + 3] = pixels[source + 3]
    }
  }
  // AND 掩码：全透明处置 1，其余置 0（alpha 通道已足够表达，这里只是格式要求）。
  const maskStart = width * height * 4
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const transparent = pixels[(height - 1 - y) * width * 4 + x * 4 + 3] === 0
      if (transparent) body[maskStart + y * maskRowBytes + (x >> 3)] |= 0x80 >> (x % 8)
    }
  }
  return Buffer.concat([dib, body])
}

function encodeIco(entries) {
  const ordered = [...entries].sort((a, b) => b.width - a.width)
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(ordered.length, 4)
  let offset = 6 + ordered.length * 16
  const directory = Buffer.alloc(ordered.length * 16)
  ordered.forEach((entry, index) => {
    const at = index * 16
    directory[at] = entry.width === 256 ? 0 : entry.width
    directory[at + 1] = entry.height === 256 ? 0 : entry.height
    directory[at + 2] = 0
    directory[at + 3] = 0
    directory.writeUInt16LE(1, at + 4)
    directory.writeUInt16LE(32, at + 6)
    directory.writeUInt32LE(entry.data.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += entry.data.length
  })
  return Buffer.concat([header, directory, ...ordered.map((entry) => entry.data)])
}

// ---------------------------------------------------------------- 定稿美术取档

/**
 * 从 icon/file-types/src/<族>.ico 里按 --sizes 取对应档位，重新打包成产物 ico（图像字节原样搬运，
 * 不重编码，所以和定稿逐像素一致）。缺档直接报错：静默回退到 SVG 合成会让产物看起来「没换成新图」。
 */
function readArtworkEntries(name, sizes) {
  const file = path.join(artworkDir, `${name}.ico`)
  if (!existsSync(file)) throw new Error(`定稿美术缺失：${path.relative(repoRoot, file)}（${name} 在 ARTWORK_FAMILIES 里）`)
  const buffer = readFileSync(file)
  const relative = path.relative(repoRoot, file)
  if (buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) throw new Error(`${relative} 不是 icon 目录`)
  const bySize = new Map()
  for (let index = 0; index < buffer.readUInt16LE(4); index += 1) {
    const at = 6 + index * 16
    const width = buffer[at] === 0 ? 256 : buffer[at]
    const length = buffer.readUInt32LE(at + 8)
    const offset = buffer.readUInt32LE(at + 12)
    if (offset + length > buffer.length) throw new Error(`${relative} 的 ${width}px 档数据越界`)
    bySize.set(width, buffer.subarray(offset, offset + length))
  }
  return sizes.map((size) => {
    const png = bySize.get(size)
    if (!png) throw new Error(`${relative} 缺少 ${size}px 档：调整 manifest.sizes 或补定稿`)
    if (png.readUInt32BE(0) !== 0x89504e47) throw new Error(`${relative} 的 ${size}px 档不是 PNG 封装，预览页取不到图`)
    return { width: size, height: size, format: 'png', data: png }
  })
}

// ---------------------------------------------------------------- 光栅化

function resolveBrowserCandidates(explicit) {
  const candidates = []
  if (explicit) candidates.push({ executablePath: explicit })
  else {
    if (process.env.CHROME_PATH) candidates.push({ executablePath: process.env.CHROME_PATH })
    if (process.env.EDGE_PATH) candidates.push({ executablePath: process.env.EDGE_PATH })
  }
  candidates.push({ channel: 'msedge' }, { channel: 'chrome' })
  return candidates
}

async function openRasterizer(browserPath) {
  const { chromium } = await import('playwright-core')
  const failures = []
  let activeBrowser = null
  for (const option of resolveBrowserCandidates(browserPath)) {
    try {
      activeBrowser = await chromium.launch(option)
      break
    } catch (error) {
      failures.push(`${option.channel ?? option.executablePath}: ${String(error.message).split('\n')[0]}`)
    }
  }
  if (!activeBrowser) throw new Error(`无法启动本机浏览器渲染图标（${failures.join(' | ')}）。可用 --browser <路径> 指定。`)
  const page = await (await activeBrowser.newContext({ deviceScaleFactor: 1 })).newPage()
  await page.setContent('<!doctype html><body></body>')
  /** 字标宽度/字号之比：在 100px 上量，避免小字号的取整误差，比例本身与尺寸无关。 */
  const measureLabel = (label) =>
    page.evaluate((text) => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.font = '700 100px "Segoe UI", Arial, sans-serif'
      return ctx.measureText(text).width / 100
    }, label)
  const render = async (svg, size) => {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block}</style></head><body>${svg}</body></html>`, { waitUntil: 'load' })
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    return page.screenshot({ omitBackground: true, animations: 'disabled' })
  }
  return { browser: activeBrowser, measureLabel, render }
}

// ---------------------------------------------------------------- 预览页

function previewHtml(families, colors, render) {
  const rows = families
    .map((family) => {
      const color = colors.get(family.token) ?? '#8e8e93'
      const strip = render.sizes.map((size) => `<span class="sz"><b>${size}</b><img src="data:image/png;base64,${render.pngByFamily[family.name][size]}" width="${Math.min(size, 64)}" height="${Math.min(size, 64)}" alt="" /></span>`).join('')
      const zoom = `<img class="zoom" src="data:image/png;base64,${render.pngByFamily[family.name][16]}" width="64" height="64" alt="" />`
      const mark = familyLetterLabel(family) || family.glyph
      return `<div class="row"><span class="name">${family.name}.ico${ARTWORK_FAMILIES.has(family.name) ? ' <i>定稿</i>' : ''}</span><span class="token" style="color:${color}">${mark}</span><span class="exts">${family.extensions.join(' ')}</span><span class="strip">${strip}</span>${zoom}</div>`
    })
    .join('')
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>文件类型系统图标 · 桌面尺寸预览</title>
    <style>
      * { box-sizing: border-box; margin: 0; }
      body { font-family: -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: #f2f2f5; color: #1d1d1f; padding: 32px 24px 72px; }
      .wrap { max-width: 1180px; margin: 0 auto; }
      h1 { font-size: 20px; font-weight: 600; }
      .sub { margin: 8px 0 24px; font-size: 12.5px; color: #6e6e73; line-height: 1.7; }
      .card { border-radius: 16px; padding: 16px; border: 1px solid #e2e2e6; background: #fbfbfd; }
      .card.dark { background: #1c1c1e; border-color: #2c2c2e; margin-top: 16px; }
      .row { display: grid; grid-template-columns: 120px 54px 1fr auto 64px; gap: 12px; align-items: center; padding: 5px 0; border-bottom: 1px solid rgba(0,0,0,.045); font-size: 11.5px; }
      .card.dark .row { border-color: rgba(255,255,255,.06); }
      .name { font-weight: 600; }
      .name i { font-style: normal; font-weight: 400; font-size: 9.5px; color: #98989d; }
      .token { font-size: 10.5px; }
      .exts { color: #8e8e93; font-family: "JetBrains Mono", Consolas, monospace; font-size: 10.5px; word-break: break-all; }
      .strip { display: flex; gap: 10px; align-items: flex-end; }
      .sz { display: flex; flex-direction: column; align-items: center; gap: 2px; }
      .sz b { font-size: 9px; font-weight: 500; color: #98989d; }
      .zoom { image-rendering: pixelated; opacity: .95; }
    </style>
  </head>
  <body>
    <div class="wrap">
      <h1>文件类型系统图标 · 纸面 + 品牌色标记</h1>
      <p class="sub">
        由 <code>script/file-type-icons/build.mjs</code> 生成，与 <code>icon/file-types/*.ico</code> 同源。<br />
        <code>markdown</code> / <code>yscene</code> 取 <code>icon/file-types/src/</code> 的定稿美术（名字后标「定稿」），其余族是脚本按中性纸面 + 品牌色标记合成。<br />
        中间依次是 16 / 24 / 32 / 48 / 256 档实际像素（256 缩到 64 显示），最右是 16px 档的 4 倍放大（pixelated），
        用来判断资源管理器小图标下是否还认得出类型。深浅两张卡模拟浅色与深色桌面壁纸。
      </p>
      <div class="card" id="light">${rows}</div>
      <div class="card dark" id="dark">${rows}</div>
    </div>
    <script>
      // 深色卡片里的 16/24/32 档太小，直接看会糊；这里只是给纸面加一点亮度提示，不代表图标分主题。
      document.querySelectorAll('#dark .sz b').forEach((el) => { el.style.color = '#7a7a80' })
    </script>
  </body>
</html>
`
}

// ---------------------------------------------------------------- 主流程

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const universe = [...new Set([...INSTALLER_DEFAULT_EXTENSIONS, ...OPEN_WITH_ONLY_EXTENSIONS])]
  const families = buildFamilies(universe)
  const colors = parseFileColors()
  const missing = families.filter((family) => !colors.has(family.token))
  if (missing.length > 0) throw new Error(`theme.css 缺少品牌色：${missing.map((family) => family.token).join(', ')}`)

  const knownIcons = new Set(families.map((family) => `${family.name}.ico`))

  const pngByFamily = {}
  const artworkEntriesByFamily = new Map()
  const svgFamilies = []
  for (const family of families) {
    if (!ARTWORK_FAMILIES.has(family.name)) {
      svgFamilies.push(family)
      continue
    }
    const entries = readArtworkEntries(family.name, args.sizes)
    artworkEntriesByFamily.set(family.name, entries)
    pngByFamily[family.name] = Object.fromEntries(entries.map((entry) => [entry.width, entry.data]))
  }

  const { browser, measureLabel, render } = await openRasterizer(args.browser)
  for (const family of svgFamilies) {
    const label = familyLetterLabel(family)
    const letterFontSize = label ? fitLetterFontSize(label, await measureLabel(label)) : 0
    pngByFamily[family.name] = {}
    for (const size of args.sizes) {
      pngByFamily[family.name][size] = await render(iconSvg(family, colors.get(family.token), size, letterFontSize), size)
    }
  }
  await browser.close()

  mkdirSync(outDir, { recursive: true })
  for (const existing of readdirSync(outDir)) {
    // 族改名后不留孤儿 ico：注册表按 manifest 写路径，残留文件只会误导排查。
    if (existing.endsWith('.ico') && !knownIcons.has(existing)) rmSync(path.join(outDir, existing))
  }

  for (const family of families) {
    const entries = artworkEntriesByFamily.get(family.name) ?? args.sizes.map((size) => ({ width: size, height: size, format: size <= BMP_MAX_SIZE ? 'bmp' : 'png', data: size <= BMP_MAX_SIZE ? encodeBmpEntry(decodePngToRgba(pngByFamily[family.name][size])) : pngByFamily[family.name][size] }))
    writeFileSync(path.join(outDir, `${family.name}.ico`), encodeIco(entries))
  }

  const extensions = {}
  for (const family of families) {
    for (const ext of family.extensions) extensions[ext] = `${family.name}.ico`
  }
  const manifest = { version: 1, sizes: args.sizes, iconDir: 'icon/file-types', defaultIcon: 'default.ico', extensions }
  // 手写这几行排版：JSON.stringify 会把短数组竖排成多行，和仓库的 biome 格式不一致，
  // 生成一次就让 check:style 红一次。
  const manifestText = `{
  "version": ${manifest.version},
  "sizes": [${manifest.sizes.join(', ')}],
  "iconDir": "${manifest.iconDir}",
  "defaultIcon": "${manifest.defaultIcon}",
  "extensions": ${JSON.stringify(manifest.extensions, null, 2).split('\n').join('\n  ')}
}
`
  writeFileSync(path.join(outDir, 'manifest.json'), manifestText, 'utf8')

  if (args.preview) {
    const asBase64 = {}
    for (const family of families) {
      asBase64[family.name] = {}
      for (const size of args.sizes) asBase64[family.name][size] = pngByFamily[family.name][size].toString('base64')
    }
    writeFileSync(path.join(repoRoot, 'docs/design/file-type-shell-icons-preview.html'), previewHtml(families, colors, { pngByFamily: asBase64, sizes: args.sizes }), 'utf8')
  }

  const coverage = universe.filter((ext) => !extensions[ext])
  console.log(`族 ${families.length} 个 / 覆盖后缀 ${universe.length - coverage.length}/${universe.length} → ${path.relative(repoRoot, outDir)}`)
  if (coverage.length > 0) console.warn(`未覆盖：${coverage.join(', ')}`)
}

// 被测试 import 时不要顺手重画一遍图标。
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  void main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}

export { ARTWORK_FAMILIES, artworkDir, buildFamilies, FAMILY_NAMES, familyLetterLabel, fitLetterFontSize, iconSvg, markMarkup, readArtworkEntries, SHELL_MARK }
