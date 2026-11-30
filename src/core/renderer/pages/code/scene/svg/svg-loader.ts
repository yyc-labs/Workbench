import { resolveActualViewBox } from '../../../../../domain/yscene/geometry'
import type { SceneModuleAsset, SceneModuleFailure, SceneModuleFailureReason, SceneModuleLoadResult, YSceneModule, YSceneSize, YSceneViewBox } from '../../../../../domain/yscene/types'
import { namespaceSvgRoot } from './svg-namespace'
import { SCENE_MODULE_MAX_ELEMENTS, sanitizeSceneSvgMarkup } from './svg-sanitizer'

export type { SceneModuleFailureReason, SceneModuleFailure, SceneModuleAsset, SceneModuleLoadResult }

/**
 * 模块 SVG 的读取与预处理：项目文件 → 消毒 → DOM 解析 → 命名空间化。
 *
 * 读文件复用 readProjectFile：主进程已经把路径夹在项目根内，越界引用在读这一层就会失败，
 * 场景引擎只需要把失败折算成模块级错误态。文件类型分派见 module/loaders.ts。
 */

/** FNV-1a：够用来判断「同一份内容不需要重载」，不做安全用途。 */
export function hashSvgText(text: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

function decodeBase64ToText(base64: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
    return new TextDecoder('utf-8').decode(bytes)
  } catch {
    return null
  }
}

function toLength(value: string | null): number | null {
  if (!value) return null
  const matched = /-?\d*\.?\d+/.exec(value)
  if (!matched) return null
  const parsed = Number(matched[0])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function prepareSceneModuleSvg(input: { module: YSceneModule; instanceId: string; source: string; mtimeMs: number; keepStyleBlocks?: boolean }): SceneModuleLoadResult {
  const { module, instanceId, source, mtimeMs, keepStyleBlocks } = input
  const sanitized = sanitizeSceneSvgMarkup(source, { keepStyleBlocks })
  if (!sanitized.ok) {
    return { ok: false, failure: { moduleId: module.id, relativePath: module.src, reason: 'oversized', message: `${module.src} is larger than the scene module size limit` } }
  }

  const parsed = new DOMParser().parseFromString(sanitized.markup, 'image/svg+xml')
  if (parsed.querySelector('parsererror')) {
    return { ok: false, failure: { moduleId: module.id, relativePath: module.src, reason: 'invalid-xml', message: 'SVG is not well-formed XML' } }
  }
  const root = parsed.documentElement
  if (!root || root.tagName.toLowerCase() !== 'svg') {
    return { ok: false, failure: { moduleId: module.id, relativePath: module.src, reason: 'not-svg', message: 'File root is not an <svg> element' } }
  }
  if (root.querySelectorAll('*').length > SCENE_MODULE_MAX_ELEMENTS) {
    return { ok: false, failure: { moduleId: module.id, relativePath: module.src, reason: 'too-complex', message: `SVG has more than ${SCENE_MODULE_MAX_ELEMENTS} elements` } }
  }

  const namespaced = namespaceSvgRoot(root, instanceId)
  const viewBoxAttribute = root.getAttribute('viewBox')
  const intrinsicWidth = toLength(root.getAttribute('width'))
  const intrinsicHeight = toLength(root.getAttribute('height'))
  const intrinsicSize = intrinsicWidth && intrinsicHeight ? { width: intrinsicWidth, height: intrinsicHeight } : null
  const actualViewBox = resolveActualViewBox(viewBoxAttribute, intrinsicSize)

  return {
    ok: true,
    asset: {
      moduleId: module.id,
      relativePath: module.src,
      innerMarkup: namespaced.innerMarkup,
      elementIds: namespaced.elementIds,
      viewBox: viewBoxAttribute,
      parsedViewBox: actualViewBox,
      intrinsicSize,
      styleScopeId: sanitized.styleScopeId,
      // 按「产出的标记」而非源文本取哈希：mermaid 同一段源码在深浅主题下产物不同，只哈希源文会误判成无需重载。
      hash: hashSvgText(`${namespaced.innerMarkup}\n${viewBoxAttribute ?? ''}\n${sanitized.styleScopeId ?? ''}`),
      mtimeMs,
    },
  }
}

/** 读盘：失败一律折算成模块级 failure，不抛给上层。 */
export async function readSceneModuleSource(projectPath: string, module: YSceneModule): Promise<{ ok: true; source: string; mtimeMs: number } | { ok: false; failure: SceneModuleFailure }> {
  try {
    const result = await window.electronAPI.readProjectFile(projectPath, module.src)
    const source = result.encoding === 'base64' ? decodeBase64ToText(result.content) : result.content
    if (source === null) {
      return { ok: false, failure: { moduleId: module.id, relativePath: module.src, reason: 'invalid-xml', message: 'Module content could not be decoded as UTF-8' } }
    }
    return { ok: true, source, mtimeMs: result.mtimeMs }
  } catch (error) {
    return { ok: false, failure: { moduleId: module.id, relativePath: module.src, reason: 'missing', message: error instanceof Error ? error.message : String(error) } }
  }
}

/** `type: 'svg'` 管线：读文件 → 消毒 → DOM 解析 → 命名空间化。 */
export async function loadSceneModuleSvg(projectPath: string, module: YSceneModule, instanceId: string): Promise<SceneModuleLoadResult> {
  const read = await readSceneModuleSource(projectPath, module)
  if (!read.ok) return read
  return prepareSceneModuleSvg({ module, instanceId, source: read.source, mtimeMs: read.mtimeMs })
}
