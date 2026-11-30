import { computeSceneBounds, inferPortSide, parseViewBox } from './geometry'
import { lookupSceneOrigin, type SceneSourceOrigin } from './imports'
import { inferSceneModuleType } from './modules'
import { normalizeAutoLayout } from './layout'
import { sceneManifestSchema, type YSceneManifest, type YSceneManifestEdgeEndpoint } from './schema'
import { resolveResourcePath, type SceneSourceResolver, validateSceneSemantics } from './semantic-validator'
import { type SceneResource, type SceneResourceKind, YSCENE_MANIFEST_TYPE, type YSceneDiagnostic, type YSceneEdgeEndpoint, type YSceneGraph, type YSceneInstance, type YSceneInteractionPayload, type YSceneModule, type YSceneParseResult, type YScenePort, type YScenePortSide } from './types'

/**
 * 把展开后的清单对象转成内部 Scene Graph：Zod 结构 → 跨对象语义 → 归一化。
 * 任何一步失败都返回结构化诊断（不抛异常），由 Viewer 决定是降级到源码还是局部报错。
 *
 * 这一层不知道 `$include` 存在：文本解析、片段展开、文件读取都归 `scene.imports.ts`。
 * 传进来的是完整场景对象 + 来源映射，所以本文件保持同步、纯函数、DOM-free。
 */

export type ParseSceneInput = {
  /** `expandSceneIncludes` 展开完成的清单对象。 */
  manifest: unknown
  /** 入口 `.yscene` 相对项目根的 posix 路径，来源信息缺失时的缺省基准。 */
  sceneRelativePath: string
  /** 展开后 JSON Pointer → 来源，用于把错误指回片段、按片段目录折算相对路径。 */
  origins?: Map<string, SceneSourceOrigin>
}

type ZodIssueLike = { code?: string; message: string; path: Array<string | number> }

function originOf(origins: Map<string, SceneSourceOrigin> | undefined, segments: Array<string | number>): SceneSourceOrigin | null {
  if (!origins || origins.size === 0) return null
  return lookupSceneOrigin(origins, segments.map((segment) => `/${segment}`).join(''))
}

function issueToDiagnostic(issue: ZodIssueLike, origins?: Map<string, SceneSourceOrigin>): YSceneDiagnostic {
  const path = issue.path.reduce<string>((acc, segment) => (typeof segment === 'number' ? `${acc}[${segment}]` : acc ? `${acc}.${segment}` : String(segment)), '')
  const origin = originOf(origins, issue.path)
  // 片段展开后的下标是场景内的全局位置，来源文件里的「第几条」才是作者能对照的坐标。
  const suffix = `${path ? ` at ${path}` : ''}${origin ? ` (${origin.filePath} · 第 ${origin.itemIndex + 1} 条)` : ''}`
  const code = issue.code === 'unrecognized_keys' ? 'schema.unknown-field' : `schema.${issue.code ?? 'invalid'}`
  return { level: 'error', code, message: `${issue.message}${suffix}`, path, file: origin?.filePath }
}

/** 协议版本不匹配单独提示，避免 Agent 误以为字段写错了。 */
function detectVersionMismatch(source: unknown): YSceneDiagnostic | null {
  if (typeof source !== 'object' || source === null) return null
  const record = source as Record<string, unknown>
  const typeMismatch = 'type' in record && record.type !== YSCENE_MANIFEST_TYPE
  const versionMismatch = 'schemaVersion' in record && record.schemaVersion !== 1
  if (!typeMismatch && !versionMismatch) return null
  const details: string[] = []
  if (typeMismatch) details.push(`type should be "${YSCENE_MANIFEST_TYPE}"`)
  if (versionMismatch) details.push('schemaVersion 1 is the only supported version')
  return { level: 'error', code: 'schema.version-unsupported', message: `Manifest is not compatible with this Workbench: ${details.join('; ')}` }
}

function toModule(entry: YSceneManifest['modules'][number], declaringFile: string): YSceneModule {
  const ports: Record<string, YScenePort> = {}
  const viewBox = parseViewBox(entry.viewBox)
  for (const [portId, port] of Object.entries(entry.ports ?? {})) {
    const side: YScenePortSide = port.side ?? (viewBox ? inferPortSide(viewBox, { x: port.x, y: port.y }) : 'right')
    ports[portId] = { x: port.x, y: port.y, side }
  }
  const resolvedSrc = resolveResourcePath(declaringFile, entry.src)
  const src = resolvedSrc.ok ? resolvedSrc.relativePath : entry.src
  return {
    id: entry.id,
    src,
    type: entry.type ?? inferSceneModuleType(src) ?? 'svg',
    declaredViewBox: viewBox,
    ports,
    title: entry.title ?? null,
  }
}

function toInstance(entry: YSceneManifest['instances'][number], modulesById: Map<string, YSceneModule>): YSceneInstance {
  const module = modulesById.get(entry.module)
  const declaredSize = entry.size ?? (module?.declaredViewBox ? { width: module.declaredViewBox.width, height: module.declaredViewBox.height } : null)
  return {
    id: entry.id,
    moduleId: entry.module,
    position: { x: entry.position.x, y: entry.position.y },
    // 尺寸缺省时先按 viewBox 铺，真正拿不到 viewBox 的模块在加载阶段用 SVG 根节点尺寸回填。
    size: declaredSize ?? { width: 0, height: 0 },
    sizeDerived: declaredSize === null,
    z: entry.z ?? 0,
  }
}

/** 端点映射：`scene` 写法按声明文件折算成项目内路径，端口写法直接搬 id。 */
function toEdgeEndpoint(endpoint: YSceneManifestEdgeEndpoint, declaringFile: string): YSceneEdgeEndpoint | null {
  if (endpoint.scene) {
    const resolved = resolveResourcePath(declaringFile, endpoint.scene)
    return { kind: 'scene', scenePath: resolved.ok ? resolved.relativePath : endpoint.scene, title: endpoint.title ?? null }
  }
  if (!endpoint.instance || !endpoint.port) return null
  return { kind: 'port', instanceId: endpoint.instance, portId: endpoint.port }
}

/** 清单把 action 与 payload 分开写；内部模型合成可判别联合，动作处理器只需一次 switch。 */
function toPayload(interaction: NonNullable<YSceneManifest['interactions']>[number], declaringFile: string): YSceneInteractionPayload {
  // 交互引用同样按声明文件折算，展开后的场景才能脱离片段直接执行动作。
  const toProjectPath = (reference: string | undefined, fallback: string | undefined) => {
    if (!reference) return fallback
    const resolved = resolveResourcePath(declaringFile, reference)
    return resolved.ok ? resolved.relativePath : reference
  }
  switch (interaction.action) {
    case 'show-tooltip':
      return { action: 'show-tooltip', text: interaction.payload.text }
    case 'open-inspector':
      return { action: 'open-inspector', document: toProjectPath(interaction.payload.document, interaction.payload.document), text: interaction.payload.text, title: interaction.payload.title }
    case 'navigate-to':
      return { action: 'navigate-to', scene: toProjectPath(interaction.payload.scene, interaction.payload.scene) ?? interaction.payload.scene, title: interaction.payload.title }
    case 'open-file':
      return { action: 'open-file', file: toProjectPath(interaction.payload.file, interaction.payload.file) ?? interaction.payload.file }
    default:
      return { action: 'highlight-related' }
  }
}

export function parseSceneManifest({ manifest: rawManifest, sceneRelativePath, origins }: ParseSceneInput): YSceneParseResult & { manifest: YSceneManifest | null } {
  const sources = createSceneSourceResolver(origins, sceneRelativePath)
  const declaringFileOf = (collection: string, index: number): string => sources?.fileOf(collection, index) ?? sceneRelativePath

  const parsed = sceneManifestSchema.safeParse(rawManifest)
  if (!parsed.success) {
    const diagnostics: YSceneDiagnostic[] = parsed.error.issues.map((issue) => issueToDiagnostic(issue as ZodIssueLike, origins)).slice(0, 12)
    const version = detectVersionMismatch(rawManifest)
    if (version) diagnostics.unshift(version)
    if (diagnostics.length === 0) diagnostics.push({ level: 'error', code: 'schema.invalid', message: 'Manifest does not match the YScene v1 schema' })
    return { ok: false, graph: null, manifest: null, diagnostics }
  }

  const manifest = parsed.data
  const semanticIssues = validateSceneSemantics({ manifest, sceneRelativePath, sources })
  if (semanticIssues.some((issue) => issue.level === 'error')) {
    return { ok: false, graph: null, manifest, diagnostics: semanticIssues }
  }

  const modules = manifest.modules.map((module, index) => toModule(module, declaringFileOf('modules', index)))
  const modulesById = new Map(modules.map((module) => [module.id, module]))
  const instances = manifest.instances.map((instance) => toInstance(instance, modulesById)).sort((a, b) => a.z - b.z)
  const graph: YSceneGraph = {
    sceneId: manifest.scene.id,
    title: manifest.scene.title ?? null,
    layoutMode: manifest.scene.layout.mode,
    autoLayout: manifest.scene.layout.mode === 'auto' ? normalizeAutoLayout(manifest.scene.layout) : null,
    bounds: computeSceneBounds(instances),
    modules,
    instances,
    groups: (manifest.groups ?? []).map((group) => ({ id: group.id, title: group.title ?? null, instanceIds: [...group.instances] })),
    edges: (manifest.edges ?? []).flatMap((edge, index) => {
      const declaringFile = declaringFileOf('edges', index)
      const from = toEdgeEndpoint(edge.from, declaringFile)
      const to = toEdgeEndpoint(edge.to, declaringFile)
      // 语义层已保证至少一端接在本场景端口上，这里只是把结构非法的写法挡在图之外。
      if (!from || !to) return []
      return [{ id: edge.id, from, to, label: edge.label ?? null, routing: edge.routing ?? 'orthogonal' }]
    }),
    interactions: (manifest.interactions ?? []).map((interaction, index) => ({
      target: { instanceId: interaction.target.instance, elementId: interaction.target.element ?? null },
      event: interaction.event,
      action: interaction.action,
      payload: toPayload(interaction, declaringFileOf('interactions', index)),
    })),
  }

  return { ok: true, graph, manifest, diagnostics: semanticIssues }
}

/** 由来源映射生成「集合元素出自哪个文件」的查询；没有片段时返回 undefined，按入口目录折算。 */
export function createSceneSourceResolver(origins: Map<string, SceneSourceOrigin> | undefined, sceneRelativePath: string): SceneSourceResolver | undefined {
  if (!origins || origins.size === 0) return undefined
  return { fileOf: (collection, index) => lookupSceneOrigin(origins, `/${collection}/${index}`)?.filePath ?? sceneRelativePath }
}

export type CollectSceneResourcesInput = {
  /** 集合元素的声明来源，片段展开后由 Parser 生成。 */
  sources?: SceneSourceResolver
  /** 参与展开的片段文件（含入口）：改动要重新展开与校验，所以是第一类依赖。 */
  includedFiles?: string[]
}

/**
 * 场景依赖的统一出口：一份带类别的资源清单，供监听与增量更新按需筛取。
 * 只收集，不监听也不调度——变更后的处理方式仍由消费者决定。
 */
export function collectSceneResources(graph: YSceneGraph | null, sceneRelativePath: string, input?: CollectSceneResourcesInput): SceneResource[] {
  const records = new Map<string, SceneResource>()
  const add = (kind: SceneResourceKind, path: string | null | undefined, declaredBy: string) => {
    if (!path) return
    // 资源身份是 (kind, path)：同一文件被不同片段引用两次会合并，来源全部保留。
    const merged = records.get(kind + ':' + path)
    if (merged) {
      if (!merged.declaredBy.includes(declaredBy)) merged.declaredBy.push(declaredBy)
      return
    }
    records.set(kind + ':' + path, { kind, path, declaredBy: [declaredBy] })
  }

  for (const included of input?.includedFiles ?? []) add('include', included, included)
  if (!graph) return Array.from(records.values())

  // graph 的集合元素与 manifest 同序，所以下标仍是来源查询的合法键。
  graph.modules.forEach((module, index) => {
    add('module', module.src, input?.sources?.fileOf('modules', index) ?? sceneRelativePath)
  })
  graph.edges.forEach((edge, index) => {
    // 出口桩与 navigate-to 同类：只描述依赖关系，目标场景自己负责校验与渲染。
    for (const endpoint of [edge.from, edge.to]) {
      if (endpoint.kind === 'scene') add('scene-target', endpoint.scenePath, input?.sources?.fileOf('edges', index) ?? sceneRelativePath)
    }
  })
  graph.interactions.forEach((interaction, index) => {
    const declaredBy = input?.sources?.fileOf('interactions', index) ?? sceneRelativePath
    const payload = interaction.payload
    if (payload.action === 'open-inspector') add('inspector-document', payload.document, declaredBy)
    // 跳转与打开目标只描述依赖关系：改了不该重解析当前场景，这一版不注册监听。
    if (payload.action === 'navigate-to') add('scene-target', payload.scene, declaredBy)
    if (payload.action === 'open-file') add('file-target', payload.file, declaredBy)
  })
  return Array.from(records.values())
}
