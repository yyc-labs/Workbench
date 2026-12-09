/**
 * 文件类型图标的几何单源：16x16 网格上的图元列表（不含颜色、不含 JSX）。
 * renderer 的 FileIcon 组件按原样渲染，Windows/Linux 系统图标生成脚本
 * （script/release/build-file-type-icons.mjs）把它们合成「纸面 + 品牌色徽标」，
 * 两边共用同一份形状，避免应用内图标和系统图标画成两套。
 */

export type FileIconGlyph = 'letter' | 'braces' | 'chevrons' | 'hash' | 'lines' | 'image' | 'play' | 'wave' | 'archive' | 'terminal' | 'sliders' | 'key' | 'lock' | 'table' | 'database' | 'branch' | 'font' | 'chip' | 'container' | 'pie' | 'bezier' | 'hexagon'

export type FileIconPrimitive = { t: 'path'; d: string } | { t: 'circle'; cx: number; cy: number; r: number } | { t: 'rect'; x: number; y: number; w: number; h: number; rx?: number } | { t: 'ellipse'; cx: number; cy: number; rx: number; ry: number }

/** 文档底：圆角纸面 + 右上折角。 */
export const FILE_DOC_BODY_PATH = 'M8.8 2.2 11.8 5.2v7.6a1.4 1.4 0 0 1-1.4 1.4H4.2a1.4 1.4 0 0 1-1.4-1.4V3.6a1.4 1.4 0 0 1 1.4-1.4Z'
export const FILE_DOC_FOLD_PATH = 'M8.8 2.2v3h3'

/** lines 家族的正文线（同时被「纸面 + 文字线」的合成图标复用）。 */
export const FILE_TEXT_LINES_PATH = 'M5.2 8.8h4.6M5.2 10.6h3.2'

/** 非 letter 家族的图形；letter 由 label 文本渲染，无固定图元。 */
export const FILE_ICON_SHAPES: Record<Exclude<FileIconGlyph, 'letter'>, FileIconPrimitive[]> = {
  braces: [
    { t: 'path', d: 'M6.5 8c-.8 0-.9.6-.9 1.2 0 .7-.2 1-.9 1 .7 0 .9.3.9 1 0 .6.1 1.2.9 1.2' },
    { t: 'path', d: 'M8.3 8c.8 0 .9.6.9 1.2 0 .7.2 1 .9 1-.7 0-.9.3-.9 1 0 .6-.1 1.2-.9 1.2' },
  ],
  chevrons: [
    { t: 'path', d: 'M6.3 8.3 4.9 9.7l1.4 1.4' },
    { t: 'path', d: 'M8.5 8.3l1.4 1.4-1.4 1.4' },
  ],
  hash: [{ t: 'path', d: 'M6.6 8.2v4M8.6 8.2v4M5.4 9.5h4.4M5.4 11h4.4' }],
  lines: [{ t: 'path', d: FILE_TEXT_LINES_PATH }],
  image: [
    { t: 'circle', cx: 6.1, cy: 8.7, r: 0.9 },
    { t: 'path', d: 'M4.9 12l1.7-1.9 1.3 1.3 1.6-1.9 1.9 2.5' },
  ],
  play: [{ t: 'path', d: 'M6.6 8.2v4l3.6-2Z' }],
  wave: [{ t: 'path', d: 'M5 9.2v2M6.6 8.4v3.6M8.2 9.8v1.4M9.8 8.8v2.6' }],
  archive: [
    { t: 'path', d: 'M5 8.6h4.8v3.6H5Z' },
    { t: 'path', d: 'M7.4 8.6v1.2M6.8 9.8h1.2' },
  ],
  terminal: [
    { t: 'path', d: 'M5.2 8.6 6.6 10 5.2 11.4' },
    { t: 'path', d: 'M7.6 11.4h2.6' },
  ],
  sliders: [
    { t: 'path', d: 'M5 9.2h4.8M5 11.4h4.8' },
    { t: 'circle', cx: 8.4, cy: 9.2, r: 0.9 },
    { t: 'circle', cx: 6.2, cy: 11.4, r: 0.9 },
  ],
  key: [
    { t: 'circle', cx: 6.3, cy: 9.1, r: 1.5 },
    { t: 'path', d: 'M7.4 10.2 10.2 13M9.2 11.6l.9-.9M10.2 12.6l.8-.8' },
  ],
  lock: [
    { t: 'rect', x: 5.6, y: 9.8, w: 4, h: 3, rx: 0.8 },
    { t: 'path', d: 'M6.4 9.8V9a1.2 1.2 0 0 1 2.4 0v.8' },
  ],
  table: [
    { t: 'rect', x: 4.8, y: 8.4, w: 5.4, h: 4, rx: 0.8 },
    { t: 'path', d: 'M4.8 10.4h5.4M7.6 8.4v4' },
  ],
  database: [
    { t: 'ellipse', cx: 7.6, cy: 8.8, rx: 2.8, ry: 1.1 },
    { t: 'path', d: 'M4.8 8.8v2.8c0 .6 1.3 1.1 2.8 1.1s2.8-.5 2.8-1.1V8.8' },
  ],
  branch: [
    { t: 'circle', cx: 6, cy: 8.4, r: 0.9 },
    { t: 'circle', cx: 6, cy: 11.8, r: 0.9 },
    { t: 'circle', cx: 9.6, cy: 8.4, r: 0.9 },
    { t: 'path', d: 'M6 9.3v1.6M9.6 9.3v.4c0 1.3-1.1 1.9-2.4 2.1' },
  ],
  font: [{ t: 'path', d: 'M5.4 12.2 7.6 7.8l2.2 4.4M6.2 10.6h2.8' }],
  chip: [
    { t: 'rect', x: 5.4, y: 8.6, w: 4.4, h: 3.6, rx: 0.8 },
    { t: 'path', d: 'M6.8 8.6V7.6M8.4 8.6V7.6M6.8 12.2v1M8.4 12.2v1M5.4 9.6H4.4M5.4 11.2H4.4M9.8 9.6h1M9.8 11.2h1' },
  ],
  container: [
    { t: 'rect', x: 4.8, y: 9, w: 5.4, h: 3.4, rx: 0.6 },
    { t: 'path', d: 'M6.6 9v3.4M8.4 9v3.4M4.8 10.7h5.4' },
  ],
  pie: [
    { t: 'circle', cx: 7.6, cy: 10.2, r: 2.4 },
    { t: 'path', d: 'M7.6 7.8v2.4l2.1 1.1' },
  ],
  bezier: [
    { t: 'path', d: 'M5 12c.4-3.6 2-5 4.8-4.4' },
    { t: 'circle', cx: 5, cy: 12, r: 0.8 },
    { t: 'circle', cx: 9.8, cy: 7.6, r: 0.8 },
  ],
  hexagon: [{ t: 'path', d: 'M7.6 7.6l2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z' }],
}

/** renderer 里非 letter 图形的摆位：以 (7.6, 10) 为中心放大 1.8 倍。 */
export const FILE_ICON_SHAPE_TRANSFORM = { center: [7.6, 10] as const, scale: 1.8, strokeWidth: 0.72 }

export function isLetterGlyph(glyph: FileIconGlyph): glyph is 'letter' {
  return glyph === 'letter'
}
