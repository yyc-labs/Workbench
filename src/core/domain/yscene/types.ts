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

/**
 * 模块内容类型：决定加载器用哪条管线把 `src` 文件变成可绘制的 SVG 片段。
 * 新增一种就是往渲染侧的加载器注册表里加一条，场景引擎本身不用改。
 */
export type YSceneModuleType = 'svg' | 'text' | 'mermaid'

export type YSceneModule = {
  id: string
  /** 相对 `.yscene` 所在目录解析后的项目内 posix 相对路径。 */
  src: string
  type: YSceneModuleType
  /** 清单声明的 viewBox；缺省时回落到 SVG 根节点自带的 viewBox/width/height。 */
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

/**
 * 连线端点：落在本场景的端口上（`port`），或写成另一个 `.yscene` 的出口桩（`scene`）。
 * 出口桩只画到场景边界外，不读第二个文件——目标场景的坐标归它自己管。
 */
export type YSceneEdgeEndpoint = { kind: 'port'; instanceId: string; portId: string } | { kind: 'scene'; scenePath: string; title: string | null }

/**
 * 分组：把若干实例圈在同一块底色里，只描述「谁和谁是一伙」，
 * 框的位置与大小由成员算出，作者不写坐标。
 */
export type YSceneGroup = {
  id: string
  title: string | null
  instanceIds: string[]
}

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

/**
 * 布局方式：`manual` 完全按作者摆位；`auto` 交给 ELK 分层算法推位置，`position` 仍是
 * 布局完成前与引擎不可用时的回落，因此两种模式下摆位字段都必填。
 */
export type YSceneLayoutMode = 'manual' | 'auto'

/** `auto` 下生效的布局参数（缺省值见 layout.ts）。 */
export type YSceneAutoLayout = {
  /** 主排列方向。 */
  direction: 'right' | 'down'
  /** 相邻节点的净间距（Scene 坐标）。 */
  nodeNodeSpacing: number
}

export type YSceneGraph = {
  sceneId: string
  title: string | null
  layoutMode: YSceneLayoutMode
  /** `layoutMode === 'auto'` 时的布局参数，否则 null。 */
  autoLayout: YSceneAutoLayout | null
  /** 场景坐标系下的内容包围盒（已含留白），用作根 SVG 的 viewBox。 */
  bounds: { x: number; y: number; width: number; height: number }
  modules: YSceneModule[]
  instances: YSceneInstance[]
  groups: YSceneGroup[]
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

export type SceneModuleFailureReason = 'missing' | 'unsupported-type' | 'invalid-xml' | 'not-svg' | 'oversized' | 'too-complex' | 'render-failed'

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
  /** 实际内容根节点声明的 viewBox；机器生成模块以此作为绘制基准。 */
  viewBox: string | null
  parsedViewBox: YSceneViewBox | null
  /** SVG 根节点声明的固有尺寸，缺 viewBox 时用来推导实例尺寸。 */
  intrinsicSize: YSceneSize | null
  elementIds: string[]
  /**
   * 保留 `<style>` 时模块内容的样式作用域根 id（mermaid 生成的样式全挂在它下面）。
   * 绘制层要把它接到承载 innerMarkup 的嵌套 `<svg>` 上，否则那些规则永远选不中。
   */
  styleScopeId: string | null
  hash: string
  mtimeMs: number
}

export type SceneModuleLoadResult = { ok: true; asset: SceneModuleAsset } | { ok: false; failure: SceneModuleFailure }
