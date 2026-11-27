import { Braces, FileCode2, FileText, Folder, Image as ImageIcon, Palette } from 'lucide-react'
import type { InlineRefIconKey } from './requirement.inlineRef'

/**
 * 后缀族 → 图标：正文里的标识胶囊和上方图例共用一份，两处才不会各画各的。
 * 颜色是另一套（按路径哈希固定分配），和图标互不绑定。
 */
export const REF_ICONS = {
  code: FileCode2,
  data: Braces,
  doc: FileText,
  file: FileText,
  folder: Folder,
  image: ImageIcon,
  style: Palette,
} satisfies Record<InlineRefIconKey, typeof FileText>

export type RefIcon = (typeof REF_ICONS)[InlineRefIconKey]

/** 输入框是命令式建胶囊的，图标先由 React 渲染进一份隐藏模板，再 clone 过去。 */
export const REF_ICON_KEYS = Object.keys(REF_ICONS) as InlineRefIconKey[]
