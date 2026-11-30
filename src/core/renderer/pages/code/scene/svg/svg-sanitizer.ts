/**
 * 场景模块的 SVG 安全过滤。
 *
 * 复用 Mermaid 已经踩过的白名单表（元素/属性/URL/CSS 四道筛），额外收紧三条场景专属规则：
 * 1. 默认丢掉模块内的 `<style>` 块：ID 会被命名空间化，但类名不会，保留下来必然跨模块污染；
 *    机器生成的模块（mermaid）例外，样式选择器以根节点 id 为作用域，连同 `styleScopeId` 一起保留；
 * 2. 元素数量与字节数上限：Agent 生成的异常巨型 SVG 直接判为模块错误，不拖垮整个画布；
 * 3. `xlink:href` 归一成 SVG2 的 `href`，否则白名单会把它当未知属性丢掉，`<use>` 失去目标。
 */

import { sanitizeMermaidSvgMarkup } from '../../code.markdownMermaid.sanitize'

export const SCENE_MODULE_MAX_BYTES = 2 * 1024 * 1024
export const SCENE_MODULE_MAX_ELEMENTS = 8000

const STYLE_BLOCK_PATTERN = /<style\b[\s\S]*?<\/style\s*>/gi
const STYLE_SCOPE_ID_PATTERN = /<\s*svg\b[^>]*\bid\s*=\s*"([^"]+)"/i
const XLINK_HREF_PATTERN = /\bxlink:href\s*=/gi
const XLINK_NAMESPACE_DECL = /\sxmlns:xlink\s*=\s*"[^"]*"/gi

export type SceneSvgSanitizeResult = { ok: true; markup: string; styleScopeId: string | null } | { ok: false; reason: 'oversized' }

export type SceneSvgSanitizeOptions = {
  /**
   * 保留 `<style>` 块。只给机器生成的模块（mermaid）用：它的样式全写在以根节点 id 为前缀的
   * 选择器里，丢掉样式块等于丢掉全部配色。手写 SVG 模块必须继续丢弃，否则类名会跨模块污染。
   */
  keepStyleBlocks?: boolean
}

export function sanitizeSceneSvgMarkup(svgMarkup: string, options: SceneSvgSanitizeOptions = {}): SceneSvgSanitizeResult {
  if (new TextEncoder().encode(svgMarkup).byteLength > SCENE_MODULE_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }
  const normalized = svgMarkup.replace(XLINK_HREF_PATTERN, 'href=').replace(XLINK_NAMESPACE_DECL, '')
  const sanitized = sanitizeMermaidSvgMarkup(normalized)
  const styleScopeId = options.keepStyleBlocks ? (/<\s*style\b/i.test(sanitized) ? (STYLE_SCOPE_ID_PATTERN.exec(sanitized)?.[1] ?? null) : null) : null
  return { ok: true, markup: options.keepStyleBlocks ? sanitized : sanitized.replace(STYLE_BLOCK_PATTERN, ' '), styleScopeId }
}

/** 非 DOM 环境（测试/降级预览）可用的纯字符串入口。 */
export function stripSceneStyleBlocks(svgMarkup: string): string {
  return svgMarkup.replace(STYLE_BLOCK_PATTERN, ' ')
}
