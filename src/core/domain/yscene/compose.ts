import { buildEdgePoints, computeGroupBox, computeSceneBounds, crossSceneStub, edgeLabelAnchor, localToScenePoint, mapPointBetweenViewBoxes, pointsToPath, resolveActualViewBox, spreadEdgeLabels, trimEdgeEnds, EDGE_CORNER_RADIUS, EDGE_END_GAP } from './geometry'
import type { EdgeLabelAnchor } from './geometry'
import type { YSceneDiagnostic, YSceneEdgeEndpoint, YSceneGraph, YSceneInstance, YSceneModule, YScenePoint, YScenePortSide, YSceneSize, YSceneViewBox } from './types'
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
  /** 模块自带样式时的作用域根 id（见 SceneModuleAsset.styleScopeId），要接到承载 innerMarkup 的嵌套 `<svg>` 上。 */
  styleScopeId: string | null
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
  /** 两端各自的本地实例；出口桩那一端不在本场景，故为 null。 */
  fromInstanceId: string | null
  toInstanceId: string | null
  /** 跨场景出口桩：目标场景路径与展示名，绘制层据此画虚线并接点击跳转。 */
  crossScene: { scenePath: string; name: string } | null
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

/** 分组框：由成员实例的最终显示盒算出的并集外扩，绘制层只认这一个盒子。 */
export type ComposedGroup = {
  id: string
  title: string | null
  instanceIds: string[]
  box: { x: number; y: number; width: number; height: number }
}

export type ComposedScene = {
  /** 根 SVG 的 viewBox：由已铺放的实例与分组框包围盒推出。 */
  viewBox: string
  bounds: { x: number; y: number; width: number; height: number }
  instances: ComposedInstance[]
  groups: ComposedGroup[]
  edges: ComposedEdge[]
  ports: ComposedPort[]
  diagnostics: YSceneDiagnostic[]
}

function viewBoxAttribute(viewBox: { minX: number; minY: number; width: number; height: number } | null): string | null {
  if (!viewBox) return null
  return `${viewBox.minX} ${viewBox.minY} ${viewBox.width} ${viewBox.height}`
}

/** 实例的最终显示尺寸：显式声明优先，其次模块 viewBox，再次 SVG 固有尺寸，最后占位盒。 */
export function resolveInstanceSize(instance: YSceneInstance, module: YSceneModule | undefined, state: SceneInstanceState | undefined): { size: YSceneSize; fallback: boolean } {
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

/** 端口从声明 viewBox 换算到实际内容 viewBox，再进入 Scene；模块未就绪时返回 null，连线随后被跳过。 */
function scenePortPoint(module: YSceneModule | undefined, portId: string, composed: ComposedInstance, portBox: YSceneViewBox | null, drawBox: YSceneViewBox | null): YScenePoint | null {
  const port = module?.ports[portId]
  if (!port || !drawBox) return null
  const localPoint = portBox ? mapPointBetweenViewBoxes(portBox, drawBox, { x: port.x, y: port.y }) : { x: port.x, y: port.y }
  const instance: YSceneInstance = {
    id: composed.instanceId,
    moduleId: composed.moduleId,
    position: composed.position,
    size: composed.size,
    sizeDerived: false,
    z: 0,
  }
  return localToScenePoint(drawBox, instance, localPoint)
}

/** 出口桩胶囊要显示的目标名：作者写了 title 就用，否则退化成目标文件名（扩展名对读者没信息量）。 */
function sceneStubName(stub: YSceneEdgeEndpoint & { kind: 'scene' }): string {
  if (stub.title) return stub.title
  return (stub.scenePath.split('/').pop() ?? '').replace(/\.yscene$/i, '') || stub.scenePath
}

export function composeScene(graph: YSceneGraph, stateByInstanceId: Map<string, SceneInstanceState>): ComposedScene {
  const modulesById = toModuleById(graph.modules)
  const diagnostics: YSceneDiagnostic[] = []
  const instances: ComposedInstance[] = []
  /** 连线几何同时需要实际绘制 viewBox 和作者声明的端口 viewBox。 */
  const viewBoxByInstanceId = new Map<string, { drawBox: YSceneViewBox | null; portBox: YSceneViewBox | null }>()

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
    const drawBox = resolveActualViewBox(asset?.viewBox ?? null, asset?.intrinsicSize ?? null) ?? module?.declaredViewBox ?? null
    const portBox = module?.declaredViewBox ?? drawBox
    viewBoxByInstanceId.set(instance.id, { drawBox, portBox })
    const composed: ComposedInstance = {
      instanceId: instance.id,
      moduleId: instance.moduleId,
      title: module?.title ?? module?.id ?? instance.id,
      src: module?.src ?? '',
      position: instance.position,
      size,
      viewBox: viewBoxAttribute(drawBox),
      status: state?.status ?? 'loading',
      innerMarkup: asset?.innerMarkup ?? null,
      styleScopeId: asset?.styleScopeId ?? null,
      failureReason: state?.status === 'error' ? state.failure.reason : null,
      drawable: Boolean(asset),
    }
    instances.push(composed)
  }

  const composedById = new Map(instances.map((instance) => [instance.instanceId, instance]))
  /** 分组框按成员实例的显示盒并集算；成员还在加载时也占得住位，视口不会跳。 */
  const groups: ComposedGroup[] = []
  for (const group of graph.groups) {
    const members = group.instanceIds.map((instanceId) => composedById.get(instanceId)).filter((member): member is ComposedInstance => Boolean(member))
    const box = computeGroupBox(members)
    if (!box) continue
    groups.push({ id: group.id, title: group.title, instanceIds: group.instanceIds, box })
  }
  const edges: ComposedEdge[] = []
  /** 与 edges 同序的标签锚点，出图后统一做一次同段错开。 */
  const labelAnchors: Array<EdgeLabelAnchor | null> = []
  /** 出口桩的名字胶囊画在实例之外，包围盒要把它算进去，否则会被裁掉。 */
  const stubLabelPoints: YScenePoint[] = []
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

  /** 端口端点 → 场景坐标落点；模块未就绪或端口算不出坐标时返回 null，连线随后被跳过。 */
  const resolvePort = (endpoint: YSceneEdgeEndpoint, fallbackSide: YScenePortSide) => {
    if (endpoint.kind !== 'port') return null
    const instance = composedById.get(endpoint.instanceId)
    if (!instance?.drawable) return null
    const module = modulesById.get(instance.moduleId)
    const viewBoxes = viewBoxByInstanceId.get(instance.instanceId) ?? { drawBox: null, portBox: null }
    const point = scenePortPoint(module, endpoint.portId, instance, viewBoxes.portBox, viewBoxes.drawBox)
    if (!point) return null
    return { instance, portId: endpoint.portId, point, side: module?.ports[endpoint.portId]?.side ?? fallbackSide }
  }

  for (const edge of graph.edges) {
    const stub = edge.from.kind === 'scene' ? edge.from : edge.to.kind === 'scene' ? edge.to : null
    if (stub) {
      // 出口桩只有一端接在本场景：沿端口朝向向外伸一段虚线，末端写目标场景名，点击即跳转。
      const port = edge.from.kind === 'scene' ? resolvePort(edge.to, 'left') : resolvePort(edge.from, 'right')
      if (!port) continue
      const geometry = crossSceneStub(port.point, port.side)
      // 桩的朝向跟着端点写法走：`from: { scene }` 表示数据从外部进来，箭头落在本场景端口上。
      const points = trimEdgeEnds(edge.to.kind === 'scene' ? geometry.points : [...geometry.points].reverse(), EDGE_END_GAP)
      addPort(port.instance, port.portId, port.point, edge.id)
      stubLabelPoints.push(geometry.labelPoint)
      const name = sceneStubName(stub)
      edges.push({
        id: edge.id,
        d: pointsToPath(points),
        // 桩末端那枚胶囊既是线名也是跳转目标，作者写的 label 留在前面。
        label: edge.label ? `${edge.label} · ${name}` : name,
        labelPoint: null,
        fromPoint: { x: points[0].x, y: points[0].y },
        toPoint: { x: points[points.length - 1].x, y: points[points.length - 1].y },
        fromInstanceId: edge.from.kind === 'port' ? port.instance.instanceId : null,
        toInstanceId: edge.to.kind === 'port' ? port.instance.instanceId : null,
        crossScene: { scenePath: stub.scenePath, name },
      })
      // 胶囊中心放在桩末端之外，但错开用的基向量仍取这段线，与普通标签走同一条路径。
      const anchor = edgeLabelAnchor(points)
      labelAnchors.push(anchor ? { ...anchor, point: geometry.labelPoint } : null)
      continue
    }
    const from = resolvePort(edge.from, 'right')
    const to = resolvePort(edge.to, 'left')
    if (!from || !to) continue
    const points = buildEdgePoints(from.point, from.side, to.point, to.side, edge.routing)
    // 收口只影响绘制：端口圆点和标签仍按原始折点计算。
    const drawnPoints = trimEdgeEnds(points, EDGE_END_GAP)
    addPort(from.instance, from.portId, from.point, edge.id)
    addPort(to.instance, to.portId, to.point, edge.id)
    edges.push({
      id: edge.id,
      d: pointsToPath(drawnPoints, edge.routing === 'straight' ? 0 : EDGE_CORNER_RADIUS),
      label: edge.label,
      // 锚点稍后按「同段多标签错开」再折算一次，这里先占位。
      labelPoint: null,
      fromPoint: { x: from.point.x, y: from.point.y },
      toPoint: { x: to.point.x, y: to.point.y },
      fromInstanceId: from.instance.instanceId,
      toInstanceId: to.instance.instanceId,
      crossScene: null,
    })
    labelAnchors.push(edge.label ? edgeLabelAnchor(drawnPoints) : null)
  }

  const bounds = computeSceneBounds([...instances, ...groups.map((group) => ({ position: { x: group.box.x, y: group.box.y }, size: { width: group.box.width, height: group.box.height } })), ...stubLabelPoints.map((point) => ({ position: point, size: { width: 0, height: 0 } }))])

  // 平行连线的标签常落在同一处，沿各自线段的法线错开后才读得清。
  const labelPoints = spreadEdgeLabels(labelAnchors)
  edges.forEach((edge, index) => {
    edge.labelPoint = labelPoints[index] ?? null
  })

  return {
    viewBox: `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`,
    bounds,
    instances,
    groups,
    edges,
    ports: Array.from(ports.values()),
    diagnostics,
  }
}
