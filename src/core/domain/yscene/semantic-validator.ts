import { inferSceneModuleType } from './modules'
import type { YSceneManifest } from './schema'
import type { YSceneDiagnostic, YSceneViewBox } from './types'

/**
 * YScene 清单的语义层校验：Zod 只能判断单个字段的形状，跨对象规则集中在这里，
 * 一次性返回全部错误，便于把「还差哪几处」直接摊给 Agent。
 */

export type ResolvedResource = { ok: true; relativePath: string } | { ok: false; reason: 'absolute' | 'escapes-root'; relativePath: null }

function normalizePosix(segments: string[]): string[] {
  const result: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      // 已经越出根目录时保留 `..`，让调用方能识别「引用跑出项目外」而不是把它抵消掉。
      const last = result[result.length - 1]
      if (result.length === 0 || last === '..') result.push('..')
      else result.pop()
      continue
    }
    result.push(segment)
  }
  return result
}

/**
 * 把 manifest 里的资源引用折算成项目内 posix 相对路径。
 * 引用一律相对 `.yscene` 所在目录解析；绝对路径/盘符直接拒绝。
 * `rootRelativePath` 是场景文件相对项目根的路径，用于判断引用是否越出项目。
 */
export function resolveResourcePath(sceneRelativePath: string, reference: string): ResolvedResource {
  const trimmed = reference.trim().replace(/\\/g, '/')
  if (!trimmed) return { ok: false, reason: 'absolute', relativePath: null }
  if (/^[a-zA-Z]:\//.test(trimmed) || trimmed.startsWith('/')) return { ok: false, reason: 'absolute', relativePath: null }
  const sceneDir = sceneRelativePath.split('/').slice(0, -1)
  const resolved = normalizePosix([...sceneDir, ...trimmed.split('/')])
  if (resolved.length === 0) return { ok: false, reason: 'absolute', relativePath: null }
  if (resolved[0] === '..') return { ok: false, reason: 'escapes-root', relativePath: null }
  return { ok: true, relativePath: resolved.join('/') }
}

/** 引用是否越出 `.yscene` 自己的资源目录（同名目录约定）：只警告，不阻断渲染。 */
export function escapesSceneDirectory(sceneRelativePath: string, resolvedRelativePath: string): boolean {
  const sceneDir = sceneRelativePath.split('/').slice(0, -1).join('/')
  const parent = resolvedRelativePath.split('/').slice(0, -1).join('/')
  if (sceneDir === parent) return false
  // 场景位于项目根时，资源目录即项目根，任何未越根的引用都算「目录内」。
  return sceneDir ? !parent.startsWith(`${sceneDir}/`) : false
}

function pathLabel(segments: Array<string | number>): string {
  return segments.reduce<string>((acc, segment) => (typeof segment === 'number' ? `${acc}[${segment}]` : acc ? `${acc}.${segment}` : String(segment)), '')
}

function collectUniqueIds(ids: string[]): string[] {
  const seen = new Set<string>()
  const duplicated = new Set<string>()
  for (const id of ids) {
    if (seen.has(id)) duplicated.add(id)
    else seen.add(id)
  }
  return Array.from(duplicated)
}

export type SemanticValidationInput = {
  manifest: YSceneManifest
  /** `.yscene` 入口文件相对项目根的 posix 路径；没有来源信息时按它解析引用。 */
  sceneRelativePath: string
  /** 展开片段后，集合元素可能来自不同文件；由 Parser 注入，避免这里知道 `$include`。 */
  sources?: SceneSourceResolver
}

/** 声明来源查询：只回文件路径，相对路径基准由 resolveResourcePath 自己取目录。 */
export type SceneSourceResolver = {
  fileOf: (collection: string, index: number) => string
}

/**
 * 第一版语义层只按「声明所在文件」折算相对路径：片段里的 `../modules/x.svg` 相对片段目录，
 * 而不是入口目录——这样片段才能整段搬动。
 */
function declaringFileOf(input: SemanticValidationInput, collection: string, index: number): string {
  return input.sources?.fileOf(collection, index) ?? input.sceneRelativePath
}

/** 模块 viewBox 的可用性由解析阶段决定，这里只做端口坐标合理性提示。 */
export function validateSceneSemantics(input: SemanticValidationInput): YSceneDiagnostic[] {
  const { manifest, sceneRelativePath } = input
  const diagnostics: YSceneDiagnostic[] = []
  const push = (diagnostic: YSceneDiagnostic) => diagnostics.push(diagnostic)

  const moduleIds = manifest.modules.map((module) => module.id)
  for (const duplicated of collectUniqueIds(moduleIds)) {
    push({ level: 'error', code: 'module.id.duplicate', message: `Duplicate module id "${duplicated}"`, path: pathLabel(['modules']) })
  }
  for (const duplicated of collectUniqueIds(manifest.instances.map((instance) => instance.id))) {
    push({ level: 'error', code: 'instance.id.duplicate', message: `Duplicate instance id "${duplicated}"`, path: pathLabel(['instances']) })
  }
  for (const duplicated of collectUniqueIds((manifest.groups ?? []).map((group) => group.id))) {
    push({ level: 'error', code: 'group.id.duplicate', message: `Duplicate group id "${duplicated}"`, path: pathLabel(['groups']) })
  }
  for (const duplicated of collectUniqueIds((manifest.edges ?? []).map((edge) => edge.id))) {
    push({ level: 'error', code: 'edge.id.duplicate', message: `Duplicate edge id "${duplicated}"`, path: pathLabel(['edges']) })
  }

  const modulesById = new Map(manifest.modules.map((module, index) => [module.id, { module, index }]))

  manifest.modules.forEach((module, index) => {
    const declaringFile = declaringFileOf(input, 'modules', index)
    const resolved = resolveResourcePath(declaringFile, module.src)
    if (!resolved.ok) {
      push({
        level: 'error',
        code: resolved.reason === 'absolute' ? 'module.src.absolute' : 'module.src.outside-project',
        message: resolved.reason === 'absolute' ? `Module "${module.id}" references an absolute path "${module.src}"; use a path relative to the declaring file` : `Module "${module.id}" escapes the project root with "${module.src}"`,
        path: pathLabel(['modules', index, 'src']),
        file: declaringFile,
      })
      return
    }
    if (escapesSceneDirectory(sceneRelativePath, resolved.relativePath)) {
      push({ level: 'warning', code: 'module.src.outside-scene-dir', message: `Module "${module.id}" loads "${resolved.relativePath}", outside the scene's own resource directory`, path: pathLabel(['modules', index, 'src']), file: declaringFile })
    }
    if (!/\.[a-z0-9]+$/i.test(module.src)) {
      push({ level: 'warning', code: 'module.src.no-extension', message: `Module "${module.id}" src "${module.src}" has no file extension`, path: pathLabel(['modules', index, 'src']), file: declaringFile })
    }
    // 后缀推不出类型又没显式声明：加载器只能按 svg 兜底，几乎必然是作者笔误。
    if (!module.type && inferSceneModuleType(module.src) === null) {
      push({ level: 'warning', code: 'module.type.unsupported', message: `Module "${module.id}" src "${module.src}" has no recognizable type; declare "type" as "svg", "text" or "mermaid"`, path: pathLabel(['modules', index, 'type']), file: declaringFile })
    }
  })

  const instanceModulePairs = manifest.instances.map((instance, index) => ({ instance, index }))
  for (const { instance, index } of instanceModulePairs) {
    const referenced = modulesById.get(instance.module)
    if (!referenced) {
      push({ level: 'error', code: 'instance.module.missing', message: `Instance "${instance.id}" references unknown module "${instance.module}"`, path: pathLabel(['instances', index, 'module']) })
      continue
    }
    if (!instance.size && !referenced.module.viewBox) {
      push({ level: 'warning', code: 'instance.size.derived', message: `Instance "${instance.id}" has no size and module "${instance.module}" declares no viewBox; the SVG's own width/height is used`, path: pathLabel(['instances', index]) })
    }
  }

  const instancesById = new Map(manifest.instances.map((instance, index) => [instance.id, { instance, index }]))

  // 分组只认成员：框是算出来的，所以这里只判「成员在不在」和「有没有被两个组同时圈住」。
  const groupOwnerByInstanceId = new Map<string, string>()
  ;(manifest.groups ?? []).forEach((group, index) => {
    for (const memberId of group.instances) {
      if (!instancesById.has(memberId)) {
        push({ level: 'error', code: 'group.instance.missing', message: `Group "${group.id}" references unknown instance "${memberId}"`, path: pathLabel(['groups', index, 'instances']) })
        continue
      }
      const owner = groupOwnerByInstanceId.get(memberId)
      if (owner) {
        push({ level: 'warning', code: 'group.instance.overlap', message: `Instance "${memberId}" is a member of both "${owner}" and "${group.id}"; the two bands will overlap`, path: pathLabel(['groups', index, 'instances']) })
        continue
      }
      groupOwnerByInstanceId.set(memberId, group.id)
    }
  })

  ;(manifest.edges ?? []).forEach((edge, index) => {
    const declaringFile = declaringFileOf(input, 'edges', index)
    const stubs: string[] = []
    for (const [side, endpoint] of [
      ['from', edge.from],
      ['to', edge.to],
    ] as const) {
      // 出口桩只判「路径安不安全、是不是 .yscene」：目标场景的坐标归它自己校验，这里不读第二个文件。
      if (endpoint.scene) {
        stubs.push(side)
        const resolved = resolveResourcePath(declaringFile, endpoint.scene)
        if (!resolved.ok) {
          push({ level: 'error', code: `edge.${side}.scene.invalid`, message: `Cross-scene edge "${edge.id}" must reference a project-relative .yscene path ("${endpoint.scene}")`, path: pathLabel(['edges', index, side, 'scene']), file: declaringFile })
          continue
        }
        if (!resolved.relativePath.toLowerCase().endsWith('.yscene')) {
          push({ level: 'warning', code: `edge.${side}.scene.not-yscene`, message: `Cross-scene edge "${edge.id}" points at "${resolved.relativePath}", which is not a .yscene file`, path: pathLabel(['edges', index, side, 'scene']), file: declaringFile })
        }
        continue
      }
      const instanceId = endpoint.instance
      const portId = endpoint.port
      if (!instanceId || !portId) continue
      const referencedInstance = instancesById.get(instanceId)
      if (!referencedInstance) {
        push({ level: 'error', code: `edge.${side}.instance.missing`, message: `Edge "${edge.id}" references unknown instance "${instanceId}"`, path: pathLabel(['edges', index, side, 'instance']) })
        continue
      }
      const referencedModule = modulesById.get(referencedInstance.instance.module)
      if (!referencedModule) continue
      const port = referencedModule.module.ports?.[portId]
      if (!port) {
        push({ level: 'error', code: `edge.${side}.port.missing`, message: `Edge "${edge.id}" references unknown port "${portId}" on module "${referencedModule.module.id}"`, path: pathLabel(['edges', index, side, 'port']) })
        continue
      }
      const viewBox = toViewBox(referencedModule.module.viewBox)
      if (viewBox && isFarOutsideViewBox(viewBox, port)) {
        push({ level: 'warning', code: `edge.${side}.port.outside`, message: `Port "${portId}" of module "${referencedModule.module.id}" sits far outside its viewBox`, path: pathLabel(['modules', referencedModule.index, 'ports', portId]) })
      }
    }
    // 出口桩得有一端真的接在本场景上，否则这条线在画布上没有任何落点。
    if (stubs.length === 2) {
      push({ level: 'error', code: 'edge.scene.anchor.missing', message: `Edge "${edge.id}" has both ends as cross-scene stubs; one end must sit on a port of this scene`, path: pathLabel(['edges', index]) })
    }
    if (edge.from.instance && edge.to.instance && edge.from.instance === edge.to.instance) {
      push({ level: 'warning', code: 'edge.self-reference', message: `Edge "${edge.id}" connects instance "${edge.from.instance}" to itself`, path: pathLabel(['edges', index]) })
    }
  })

  ;(manifest.interactions ?? []).forEach((interaction, index) => {
    const declaringFile = declaringFileOf(input, 'interactions', index)
    const referencedInstance = instancesById.get(interaction.target.instance)
    if (!referencedInstance) {
      push({ level: 'error', code: 'interaction.instance.missing', message: `Interaction targets unknown instance "${interaction.target.instance}"`, path: pathLabel(['interactions', index, 'target', 'instance']), file: declaringFile })
      return
    }
    if (interaction.action === 'open-inspector' && interaction.payload.document) {
      const resolved = resolveResourcePath(declaringFile, interaction.payload.document)
      if (!resolved.ok) {
        push({ level: 'error', code: 'interaction.document.invalid', message: `Inspector document "${interaction.payload.document}" must be a project-relative path`, path: pathLabel(['interactions', index, 'payload', 'document']), file: declaringFile })
      }
    }
    if (interaction.action === 'navigate-to') {
      const resolved = resolveResourcePath(declaringFile, interaction.payload.scene)
      if (!resolved.ok) {
        push({ level: 'error', code: 'interaction.scene.invalid', message: `Navigation target "${interaction.payload.scene}" must be a project-relative path`, path: pathLabel(['interactions', index, 'payload', 'scene']), file: declaringFile })
      } else if (!resolved.relativePath.toLowerCase().endsWith('.yscene')) {
        push({ level: 'warning', code: 'interaction.scene.not-yscene', message: `Navigation target "${resolved.relativePath}" is not a .yscene file`, path: pathLabel(['interactions', index, 'payload', 'scene']), file: declaringFile })
      }
    }
    if (interaction.action === 'open-file') {
      const resolved = resolveResourcePath(declaringFile, interaction.payload.file)
      if (!resolved.ok) {
        push({ level: 'error', code: 'interaction.file.invalid', message: `Open-file target "${interaction.payload.file}" must be a project-relative path`, path: pathLabel(['interactions', index, 'payload', 'file']), file: declaringFile })
      }
    }
  })

  return diagnostics
}

/** viewBox 字符串只在语义层需要时解析，避免和解析阶段循环依赖。 */
function toViewBox(viewBox: string | undefined): YSceneViewBox | null {
  if (!viewBox) return null
  const parts = viewBox
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (parts.length !== 4 || !parts.every((value) => Number.isFinite(value))) return null
  const [minX, minY, width, height] = parts as [number, number, number, number]
  if (width <= 0 || height <= 0) return null
  return { minX, minY, width, height }
}

/** 端口偏离 viewBox 超过一个宽高才提示，正常贴边端口不应被刷屏。 */
function isFarOutsideViewBox(viewBox: YSceneViewBox, port: { x: number; y: number }): boolean {
  const toleranceX = viewBox.width
  const toleranceY = viewBox.height
  return port.x < viewBox.minX - toleranceX || port.x > viewBox.minX + viewBox.width + toleranceX || port.y < viewBox.minY - toleranceY || port.y > viewBox.minY + viewBox.height + toleranceY
}

export type InteractionElementCheckInput = {
  manifest: YSceneManifest
  /** instanceId → 该模块 SVG 中出现的 data-element-id 集合。 */
  elementIdsByInstanceId: Map<string, Set<string>>
}

/**
 * 元素级引用要等 SVG 解析完才知道，放在加载阶段补一轮，
 * 让「interaction 指向不存在的节点」以警告形式出现在同一份诊断列表里。
 */
export function validateInteractionElements(input: InteractionElementCheckInput): YSceneDiagnostic[] {
  const diagnostics: YSceneDiagnostic[] = []
  ;(input.manifest.interactions ?? []).forEach((interaction, index) => {
    const elementId = interaction.target.element
    if (!elementId) return
    const known = input.elementIdsByInstanceId.get(interaction.target.instance)
    if (!known) return
    if (!known.has(elementId)) {
      diagnostics.push({ level: 'warning', code: 'interaction.element.missing', message: `Interaction targets element "${elementId}" which is not present in instance "${interaction.target.instance}"`, path: pathLabel(['interactions', index, 'target', 'element']) })
    }
  })
  return diagnostics
}
