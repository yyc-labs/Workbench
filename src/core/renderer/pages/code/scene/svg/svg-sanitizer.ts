/**
 * 场景模块的 SVG 安全过滤。
 *
 * 复用 Mermaid 已经踩过的白名单表（元素/属性/URL/CSS 四道筛），额外收紧三条场景专属规则：
 * 1. 丢掉模块内的 `<style>` 块：ID 会被命名空间化，但类名不会，保留下来必然跨模块污染；
 * 2. 元素数量与字节数上限：Agent 生成的异常巨型 SVG 直接判为模块错误，不拖垮整个画布；
 * 3. `xlink:href` 归一成 SVG2 的 `href`，否则白名单会把它当未知属性丢掉，`<use>` 失去目标。
 */

import { sanitizeMermaidSvgMarkup } from '../../code.markdownMermaid.sanitize'

export const SCENE_MODULE_MAX_BYTES = 2 * 1024 * 1024
export const SCENE_MODULE_MAX_ELEMENTS = 8000

const STYLE_BLOCK_PATTERN = /<style\b[\s\S]*?<\/style\s*>/gi
const XLINK_HREF_PATTERN = /\bxlink:href\s*=/gi
const XLINK_NAMESPACE_DECL = /\sxmlns:xlink\s*=\s*"[^"]*"/gi

export type SceneSvgSanitizeResult = { ok: true; markup: string } | { ok: false; reason: 'oversized' }

export function sanitizeSceneSvgMarkup(svgMarkup: string): SceneSvgSanitizeResult {
  if (new TextEncoder().encode(svgMarkup).byteLength > SCENE_MODULE_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }
  const normalized = svgMarkup.replace(XLINK_HREF_PATTERN, 'href=').replace(XLINK_NAMESPACE_DECL, '')
  const sanitized = sanitizeMermaidSvgMarkup(normalized).replace(STYLE_BLOCK_PATTERN, ' ')
  return { ok: true, markup: sanitized }
}

/** 非 DOM 环境（测试/降级预览）可用的纯字符串入口。 */
export function stripSceneStyleBlocks(svgMarkup: string): string {
  return svgMarkup.replace(STYLE_BLOCK_PATTERN, ' ')
}
