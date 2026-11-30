/**
 * 模块类型与文件后缀的对应表。
 *
 * `modules[].type` 缺省时按后缀推断，显式写法优先。类型真正决定的是「用哪条管线把文件变成
 * SVG 片段」，所以这张表只服务于推断；渲染侧的加载器注册表才是分派依据（见 pages/code/scene/module/loaders.ts）。
 */

import type { YSceneModuleType } from './types'

export const SCENE_MODULE_EXTENSIONS: Record<YSceneModuleType, readonly string[]> = {
  svg: ['svg'],
  text: ['md', 'markdown', 'txt'],
  mermaid: ['mmd', 'mermaid'],
}

function fileExtension(src: string): string {
  const name = src.split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** 后缀推不出类型时返回 null，由调用方决定回落策略。 */
export function inferSceneModuleType(src: string): YSceneModuleType | null {
  const extension = fileExtension(src)
  if (!extension) return null
  for (const [type, extensions] of Object.entries(SCENE_MODULE_EXTENSIONS) as [YSceneModuleType, readonly string[]][]) {
    if (extensions.includes(extension)) return type
  }
  return null
}
