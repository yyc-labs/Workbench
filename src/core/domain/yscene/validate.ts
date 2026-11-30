import { type ExpandedScene, expandSceneIncludes } from './imports'
import { parseSceneManifest } from './parser'
import type { YSceneManifest } from './schema'
import type { YSceneDiagnostic, YSceneGraph } from './types'

/**
 * Domain 校验入口（docs/todo/22 §3）：纯函数，输入是文本与注入的读取回调，不碰 fs。
 * 调用方禁止自己串「parse 再 validateSemantics 再查文件」；完整校验（含资源存在性）
 * 走 application/scene/validate-scene-file。
 */

export type ValidateSceneInput = {
  source: string
  /** 入口 `.yscene` 相对项目根的 posix 路径。 */
  sceneRelativePath: string
  readFile: (relativePath: string) => Promise<string>
}

export type ValidateSceneOutput = {
  manifest: YSceneManifest | null
  graph: YSceneGraph | null
  diagnostics: YSceneDiagnostic[]
  expanded: ExpandedScene
}

export async function validateScene(input: ValidateSceneInput): Promise<ValidateSceneOutput> {
  const expanded = await expandSceneIncludes({ source: input.source, sceneRelativePath: input.sceneRelativePath, readFile: input.readFile })
  if (expanded.manifest === null) {
    return { manifest: null, graph: null, diagnostics: expanded.diagnostics, expanded }
  }
  const parsed = parseSceneManifest({ manifest: expanded.manifest, sceneRelativePath: input.sceneRelativePath, origins: expanded.origins })
  return {
    manifest: parsed.manifest,
    graph: parsed.graph,
    diagnostics: [...expanded.diagnostics, ...parsed.diagnostics],
    expanded,
  }
}
