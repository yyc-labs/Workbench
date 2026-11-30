/**
 * YScene 场景协议的内部数据模型（Scene Graph）。
 *
 * `.yscene` 文件是磁盘上的声明式清单（manifest），由 schema.ts 校验；本文件描述的是
 * Workbench 实际操作的结构：viewBox 已解析成数值、端口已带默认朝向、引用已收敛成 ID 对。
 */

export const YSCENE_FILE_EXTENSION = '.yscene'
export const YSCENE_MANIFEST_TYPE = 'workbench-yscene'
export const YSCENE_SCHEMA_VERSION = 1

export type YScenePortSide = 'left' | 'right' | 'top' | 'bottom'

export type YScenePoint = { x: number; y: number }

export type YSceneSize = { width: number; height: number }

/** SVG viewBox 解析结果（含非零 min-x/min-y 偏移）。 */
export type YSceneViewBox = { minX: number; minY: number; width: number; height: number }

export type YSceneEvent = 'hover' | 'click' | 'dblclick' | 'contextmenu' | 'focus'

export type YSceneAction = 'show-tooltip' | 'open-inspector' | 'navigate-to' | 'highlight-related' | 'open-file'

export type YSceneEdgeRouting = 'straight' | 'orthogonal'

export type YScenePort = YScenePoint & { side: YScenePortSide }

export type YSceneModule = {
  id: string
  /** 相对 `.yscene` 所在目录解析后的项目内 posix 相对路径。 */
  src: string
  /** 清单声明的 viewBox；缺省时回落到 SVG 根节点的 viewBox/width/height。 */
  declaredViewBox: YSceneViewBox | null
  ports: Record<string, YScenePort>
  title: string | null
}

export type YSceneInstance = {
  id: string
  moduleId: string
  position: YScenePoint
  size: YSceneSize
  /** size 未声明、按 viewBox 推导：加载 SVG 后若 viewBox 也缺失，需要用根节点尺寸回填。 */
  sizeDerived: boolean
  z: number
}

export type YSceneEdgeEndpoint = { instanceId: string; portId: string }

export type YSceneEdge = {
  id: string
  from: YSceneEdgeEndpoint
  to: YSceneEdgeEndpoint
  label: string | null
  routing: YSceneEdgeRouting
}

export type YSceneInteractionTarget = { instanceId: string; elementId: string | null }

export type YSceneInteractionPayload = { action: 'show-tooltip'; text: string } | { action: 'open-inspector'; document?: string; text?: string; title?: string } | { action: 'navigate-to'; scene: string; title?: string } | { action: 'highlight-related' } | { action: 'open-file'; file: string }

export type YSceneInteraction = {
  target: YSceneInteractionTarget
  event: YSceneEvent
  action: YSceneInteractionPayload['action']
  payload: YSceneInteractionPayload
}

export type YSceneGraph = {
  sceneId: string
  title: string | null
  layoutMode: 'manual'
  /** 场景坐标系下的内容包围盒（已含留白），用作根 SVG 的 viewBox。 */
  bounds: { x: number; y: number; width: number; height: number }
  modules: YSceneModule[]
  instances: YSceneInstance[]
  edges: YSceneEdge[]
  interactions: YSceneInteraction[]
}

export type YSceneDiagnostic = {
  level: 'error' | 'warning'
  /** 稳定标识，供 i18n 与 Agent 排错定位。 */
  code: string
  message: string
  /** 指向 manifest 的字段路径，如 `instances[1].module`。 */
  path?: string
  /** 声明该字段的文件（`$include` 展开后可能是片段而非入口）。 */
  file?: string
}

export type YSceneParseResult = { ok: true; graph: YSceneGraph; diagnostics: YSceneDiagnostic[] } | { ok: false; graph: null; diagnostics: YSceneDiagnostic[] }

export type YSceneEdgeGeometry = {
  edgeId: string
  points: YScenePoint[]
  labelPoint: YScenePoint | null
  from: YScenePoint
  to: YScenePoint
}

/**
 * 场景引用的资源类别。类别就是「文件变了以后该做什么」：
 * include 重新展开校验、module 只重载那一格、inspector-document 只刷新正打开的抽屉，
 * scene-target / file-target 目前只描述依赖关系，不触发当前场景重解析。
 */
export type SceneResourceKind = 'include' | 'module' | 'inspector-document' | 'scene-target' | 'file-target'

/** 场景依赖清单里的一条记录：路径已相对项目根归一化。 */
export type SceneResource = {
  path: string
  kind: SceneResourceKind
  /** 声明该引用的文件；`$include` 展开后可能是片段而非入口。同一资源可有多个来源。 */
  declaredBy: string[]
}

export type SceneModuleFailureReason = 'missing' | 'unsupported-type' | 'invalid-xml' | 'not-svg' | 'oversized' | 'too-complex'

export type SceneModuleFailure = {
  moduleId: string
  relativePath: string
  reason: SceneModuleFailureReason
  message: string
}

export type SceneModuleAsset = {
  moduleId: string
  relativePath: string
  /** 已消毒并命名空间化的模块内部标记。 */
  innerMarkup: string
  /** 用于嵌套 `<svg>` 的 viewBox：优先模块声明，其次 SVG 根节点自带。 */
  viewBox: string | null
  parsedViewBox: YSceneViewBox | null
  /** SVG 根节点声明的固有尺寸，缺 viewBox 时用来推导实例尺寸。 */
  intrinsicSize: YSceneSize | null
  elementIds: string[]
  hash: string
  mtimeMs: number
}

export type SceneModuleLoadResult = { ok: true; asset: SceneModuleAsset } | { ok: false; failure: SceneModuleFailure }
