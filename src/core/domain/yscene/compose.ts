import { buildEdgePoints, computeSceneBounds, edgeLabelAnchor, localToScenePoint, pointsToPath, resolveModuleViewBox, spreadEdgeLabels, trimEdgeEnds, EDGE_CORNER_RADIUS, EDGE_END_GAP } from './geometry'
import type { EdgeLabelAnchor } from './geometry'
import type { YSceneDiagnostic, YSceneGraph, YSceneInstance, YSceneModule, YScenePoint, YSceneSize } from './types'
import type { SceneModuleAsset, SceneModuleFailure, SceneModuleFailureReason } from './types'

/**
 * 把 Scene Graph 与「已加载的模块 SVG」合成成可直接绘制的数据结构。
 *
 * 放在纯函数里而不是组件里，是为了让模块尺寸推导、坐标换算、连线几何这些容易出错的部分
 * 可以脱离 DOM 单测；增量重载某个模块时重算整棵场景也只是几百次算术。
 */

/** 尺寸既未声明、模块又既无 viewBox 又无固有尺寸时给错误态占位用的盒子。 */
export const SCENE_PLACEHOLDER_SIZE: YSceneSize = { width: 260, height: 160 }

export type SceneInstanceState = { status: 'loading' } | { status: 'ready'; asset: SceneModuleAsset } | { status: 'error'; failure: SceneModuleFailure }

export type ComposedInstance = {
  instanceId: string
  moduleId: string
  title: string | null
  src: string
  position: YScenePoint
  size: YSceneSize
  /** 嵌套 `<svg>` 的 viewBox 属性；为 null 时按 SVG 局部坐标 1:1 铺放。 */
  viewBox: string | null
  status: SceneInstanceState['status']
  innerMarkup: string | null
  failureReason: SceneModuleFailureReason | null
  /** 加载中/出错的模块没有内容，连线需要知道它是否可用。 */
  drawable: boolean
}

export type ComposedEdge = {
  id: string
  /** 场景坐标系下的 path 数据：端点已收口、拐点已圆角。 */
  d: string
  label: string | null
  labelPoint: YScenePoint | null
  /** 端口锚点的原始场景坐标：线端收口之后仍要知道圆点画在哪。 */
  fromPoint: YScenePoint
  toPoint: YScenePoint
  fromInstanceId: string
  toInstanceId: string
}

/** 被连线用到的端口：同一端口被多条线引用只留一条，圆点不重复画。 */
export type ComposedPort = {
  key: string
  instanceId: string
  portId: string
  point: YScenePoint
  /** 挂在这个端口上的连线：关联高亮时圆点跟着线一起明暗。 */
  edgeIds: string[]
}

export type ComposedScene = {
  /** 根 SVG 的 viewBox：由已铺放的实例包围盒推出。 */
  viewBox: string
  bounds: { x: number; y: number; width: number; height: number }
  instances: ComposedInstance[]
  edges: ComposedEdge[]
  ports: ComposedPort[]
  diagnostics: YSceneDiagnostic[]
}

function viewBoxAttribute(viewBox: { minX: number; minY: number; width: number; height: number } | null): string | null {
  if (!viewBox) return null
  return `${viewBox.minX} ${viewBox.minY} ${viewBox.width} ${viewBox.height}`
}

/** 实例的最终显示尺寸：显式声明优先，其次模块 viewBox，再次 SVG 固有尺寸，最后占位盒。 */
function resolveInstanceSize(instance: YSceneInstance, module: YSceneModule | undefined, state: SceneInstanceState | undefined): { size: YSceneSize; fallback: boolean } {
  if (!instance.sizeDerived && instance.size.width > 0 && instance.size.height > 0) {
    return { size: instance.size, fallback: false }
  }
  const asset = state?.status === 'ready' ? state.asset : null
  const measured = asset?.parsedViewBox ?? asset?.intrinsicSize ?? null
  if (measured && measured.width > 0 && measured.height > 0) {
    return { size: { width: measured.width, height: measured.height }, fallback: false }
  }
  if (module?.declaredViewBox) {
    return { size: { width: module.declaredViewBox.width, height: module.declaredViewBox.height }, fallback: false }
  }
  return { size: SCENE_PLACEHOLDER_SIZE, fallback: true }
}

function toModuleById(modules: YSceneModule[]): Map<string, YSceneModule> {
  return new Map(modules.map((module) => [module.id, module]))
}

/** 语义层已保证 instance.module 存在，这里只为类型完整兜底。 */
const EMPTY_MODULE: YSceneModule = { id: '', src: '', declaredViewBox: null, ports: {}, title: null }

/** 端口从 SVG 局部坐标换算到场景坐标；模块未就绪时返回 null，连线随后被跳过。 */
function scenePortPoint(module: YSceneModule | undefined, portId: string, composed: ComposedInstance, viewBox: { minX: number; minY: number; width: number; height: number } | null): YScenePoint | null {
  const port = module?.ports[portId]
  if (!port || !viewBox) return null
  const instance: YSceneInstance = {
    id: composed.instanceId,
    moduleId: composed.moduleId,
    position: composed.position,
    size: composed.size,
    sizeDerived: false,
    z: 0,
  }
  return localToScenePoint(viewBox, instance, { x: port.x, y: port.y })
}

export function composeScene(graph: YSceneGraph, stateByInstanceId: Map<string, SceneInstanceState>): ComposedScene {
  const modulesById = toModuleById(graph.modules)
  const diagnostics: YSceneDiagnostic[] = []
  const instances: ComposedInstance[] = []
  /** 连线几何要按最终 viewBox 换算端口，先记下每个实例解析出的 viewBox。 */
  const viewBoxByInstanceId = new Map<string, ReturnType<typeof resolveModuleViewBox>>()

  for (const instance of graph.instances) {
    const module = modulesById.get(instance.moduleId)
    const state = stateByInstanceId.get(instance.id)
    const asset = state?.status === 'ready' ? state.asset : null
    const { size, fallback } = resolveInstanceSize(instance, module, state)
    if (fallback) {
      diagnostics.push({
        level: 'warning',
        code: 'instance.size.placeholder',
        message: `Instance "${instance.id}" has no measurable size (module has neither viewBox nor width/height); a placeholder box is used`,
        path: `instance:${instance.id}`,
      })
    }
    const viewBox = resolveModuleViewBox(module ?? EMPTY_MODULE, asset?.viewBox ?? null, asset?.intrinsicSize ?? null)
    viewBoxByInstanceId.set(instance.id, viewBox)
    const composed: ComposedInstance = {
      instanceId: instance.id,
      moduleId: instance.moduleId,
      title: module?.title ?? module?.id ?? instance.id,
      src: module?.src ?? '',
      position: instance.position,
      size,
      viewBox: viewBoxAttribute(viewBox),
      status: state?.status ?? 'loading',
      innerMarkup: asset?.innerMarkup ?? null,
      failureReason: state?.status === 'error' ? state.failure.reason : null,
      drawable: Boolean(asset),
    }
    instances.push(composed)
  }

  const bounds = computeSceneBounds(instances)
  const composedById = new Map(instances.map((instance) => [instance.instanceId, instance]))
  const edges: ComposedEdge[] = []
  /** 与 edges 同序的标签锚点，出图后统一做一次同段错开。 */
  const labelAnchors: Array<EdgeLabelAnchor | null> = []
  /** 端口圆点按「实例 + 端口」聚合：多条线共用一个端口时只画一次，但要知道自己挂了哪些线。 */
  const ports = new Map<string, ComposedPort>()
  const addPort = (instance: ComposedInstance, portId: string, point: YScenePoint, edgeId: string) => {
    const key = `${instance.instanceId}:${portId}`
    const existing = ports.get(key)
    if (existing) {
      existing.edgeIds.push(edgeId)
      return
    }
    ports.set(key, { key, instanceId: instance.instanceId, portId, point: { x: point.x, y: point.y }, edgeIds: [edgeId] })
  }

  for (const edge of graph.edges) {
    const fromInstance = composedById.get(edge.from.instanceId)
    const toInstance = composedById.get(edge.to.instanceId)
    if (!fromInstance || !toInstance || !fromInstance.drawable || !toInstance.drawable) continue
    const fromModule = modulesById.get(fromInstance.moduleId)
    const toModule = modulesById.get(toInstance.moduleId)
    const fromPoint = scenePortPoint(fromModule, edge.from.portId, fromInstance, viewBoxByInstanceId.get(fromInstance.instanceId) ?? null)
    const toPoint = scenePortPoint(toModule, edge.to.portId, toInstance, viewBoxByInstanceId.get(toInstance.instanceId) ?? null)
    if (!fromPoint || !toPoint) continue
    const points = buildEdgePoints(fromPoint, fromModule?.ports[edge.from.portId]?.side ?? 'right', toPoint, toModule?.ports[edge.to.portId]?.side ?? 'left', edge.routing)
    // 收口只影响绘制：端口圆点和标签仍按原始折点计算。
    const drawnPoints = trimEdgeEnds(points, EDGE_END_GAP)
    addPort(fromInstance, edge.from.portId, fromPoint, edge.id)
    addPort(toInstance, edge.to.portId, toPoint, edge.id)
    edges.push({
      id: edge.id,
      d: pointsToPath(drawnPoints, edge.routing === 'straight' ? 0 : EDGE_CORNER_RADIUS),
      label: edge.label,
      // 锚点稍后按「同段多标签错开」再折算一次，这里先占位。
      labelPoint: null,
      fromPoint: { x: fromPoint.x, y: fromPoint.y },
      toPoint: { x: toPoint.x, y: toPoint.y },
      fromInstanceId: fromInstance.instanceId,
      toInstanceId: toInstance.instanceId,
    })
    labelAnchors.push(edge.label ? edgeLabelAnchor(drawnPoints) : null)
  }

  // 平行连线的标签常落在同一处，沿各自线段的法线错开后才读得清。
  const labelPoints = spreadEdgeLabels(labelAnchors)
  edges.forEach((edge, index) => {
    edge.labelPoint = labelPoints[index] ?? null
  })

  return {
    viewBox: `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`,
    bounds,
    instances,
    edges,
    ports: Array.from(ports.values()),
    diagnostics,
  }
}
