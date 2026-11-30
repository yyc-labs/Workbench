import type { SceneModuleLoadResult, YSceneModule, YSceneModuleType } from '../../../../../domain/yscene/types'
import { renderMermaidDiagram } from '../../code.markdownMermaid'
import { loadSceneModuleSvg, prepareSceneModuleSvg, readSceneModuleSource } from '../svg/svg-loader'
import { buildSceneTextModule, isSceneTextSourceOversized } from './text-module'

/**
 * 模块类型 → 加载管线的注册表，也就是「动态插件式 Viewer 注册」的落点：
 * 新增一种模块类型只要在这里登记一条（把文件读成可绘制 SVG 片段），场景引擎与绘制层都不用改。
 */

export type SceneModuleLoaderContext = {
  projectPath: string
  module: YSceneModule
  /** 实例 id 同时是 SVG 的 ID 命名空间前缀，因此模块状态以实例为粒度。 */
  instanceId: string
  /** mermaid 的配色依赖主题；svg/text 管线忽略它。 */
  themeMode: 'light' | 'dark'
  /** 实例声明的显示宽度，用来让文本按格子宽度换行；缺省时用生成器默认宽度。 */
  declaredWidth: number | null
}

export type SceneModuleLoader = (context: SceneModuleLoaderContext) => Promise<SceneModuleLoadResult>

function failure(context: SceneModuleLoaderContext, reason: 'missing' | 'invalid-xml' | 'oversized' | 'render-failed', message: string): SceneModuleLoadResult {
  return { ok: false, failure: { moduleId: context.module.id, relativePath: context.module.src, reason, message } }
}

/** mermaid 源文件允许直接写 DSL，也容忍外面包一层 ```mermaid 围栏。 */
function stripMermaidFence(source: string): string {
  const trimmed = source.trim()
  const fenced = /^```[\w-]*\s*\n([\s\S]*?)\n?```\s*$/.exec(trimmed)
  return fenced ? fenced[1] : trimmed
}

const svgLoader: SceneModuleLoader = ({ projectPath, module, instanceId }) => loadSceneModuleSvg(projectPath, module, instanceId)

const textLoader: SceneModuleLoader = async (context) => {
  const read = await readSceneModuleSource(context.projectPath, context.module)
  if (!read.ok) return read
  if (isSceneTextSourceOversized(read.source)) {
    return failure(context, 'oversized', `${context.module.src} is larger than the scene module size limit`)
  }
  const built = buildSceneTextModule({ source: read.source, title: context.module.title, width: context.declaredWidth ?? undefined })
  return {
    ok: true,
    asset: {
      moduleId: context.module.id,
      relativePath: context.module.src,
      innerMarkup: built.innerMarkup,
      elementIds: [],
      viewBox: built.viewBox,
      parsedViewBox: { minX: 0, minY: 0, width: built.width, height: built.height },
      intrinsicSize: { width: built.width, height: built.height },
      styleScopeId: null,
      hash: built.hash,
      mtimeMs: read.mtimeMs,
    },
  }
}

const mermaidLoader: SceneModuleLoader = async (context) => {
  const read = await readSceneModuleSource(context.projectPath, context.module)
  if (!read.ok) return read
  let svgMarkup: string
  try {
    svgMarkup = await renderMermaidDiagram(`scene-${context.instanceId}`, stripMermaidFence(read.source), context.themeMode)
  } catch (error) {
    return failure(context, 'render-failed', error instanceof Error ? error.message : String(error))
  }
  return prepareSceneModuleSvg({ module: context.module, instanceId: context.instanceId, source: svgMarkup, mtimeMs: read.mtimeMs, keepStyleBlocks: true })
}

const sceneModuleLoaders: Record<YSceneModuleType, SceneModuleLoader> = {
  svg: svgLoader,
  text: textLoader,
  mermaid: mermaidLoader,
}

export function loadSceneModule(context: SceneModuleLoaderContext): Promise<SceneModuleLoadResult> {
  return sceneModuleLoaders[context.module.type](context)
}
