import { SCENE_PLACEHOLDER_SIZE } from './compose'
import type { YSceneAutoLayout, YSceneEdgeEndpoint, YSceneGraph, YScenePoint, YSceneSize } from './types'

/**
 * 自动布局（`scene.layout.mode = "auto"`）的输入构造与结果回填。
 *
 * 这一层只负责「把场景翻译成 ELK 的图，再把坐标翻译回来」，不 import elkjs 本身：
 * 布局引擎在渲染侧按需动态加载，域层保持同步、纯函数、DOM-free，单测注入一个假的 layout 即可。
 * 交给 ELK 的只有节点尺寸、分组归属与连线的先后关系——分组作为容器参与分层，连线仍然由
 * compose 层按端口坐标自己画，所以 `position` 依旧必填：布局完成前、引擎不可用时，画的就是作者写的那份。
 */

export const SCENE_AUTO_LAYOUT_DEFAULTS: YSceneAutoLayout = { direction: 'right', nodeNodeSpacing: 120 }

/** ELK 图输入的结构子集：本文件只生产这一份对象，字段名跟着 ELK 走。 */
export type SceneLayoutNode = { id: string; width?: number; height?: number; layoutOptions?: Record<string, string>; children?: SceneLayoutNode[] }

export type SceneLayoutInput = {
  id: string
  layoutOptions: Record<string, string>
  children: SceneLayoutNode[]
  edges: Array<{ id: string; sources: string[]; targets: string[] }>
}

export type SceneLayoutResultNode = { id?: string; x?: number; y?: number; width?: number; height?: number; children?: SceneLayoutResultNode[] }

export type SceneLayoutResult = { children?: SceneLayoutResultNode[] }

/** 逐字段取缺省：整块覆盖会把显式的 `undefined` 当成值搬进来。 */
export function normalizeAutoLayout(layout: Partial<YSceneAutoLayout> | null): YSceneAutoLayout {
  return {
    direction: layout?.direction ?? SCENE_AUTO_LAYOUT_DEFAULTS.direction,
    nodeNodeSpacing: layout?.nodeNodeSpacing ?? SCENE_AUTO_LAYOUT_DEFAULTS.nodeNodeSpacing,
  }
}

function instanceSizeOf(size: YSceneSize | null | undefined): YSceneSize {
  if (size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0) return size
  return SCENE_PLACEHOLDER_SIZE
}

function endpointInstanceId(endpoint: YSceneEdgeEndpoint): string | null {
  return endpoint.kind === 'port' ? endpoint.instanceId : null
}

export function buildSceneLayoutInput(graph: YSceneGraph, sizes: Map<string, YSceneSize>, layout: YSceneAutoLayout | null = graph.autoLayout): SceneLayoutInput {
  const options = normalizeAutoLayout(layout)
  const leaf = (instanceId: string) => {
    const size = instanceSizeOf(sizes.get(instanceId))
    return { id: instanceId, width: Math.round(size.width), height: Math.round(size.height) }
  }
  // 分组交给 ELK 当容器（一个实例只属于第一个命中的分组，重叠已经在语义层警告过）。
  const ownerByInstanceId = new Map<string, string>()
  for (const group of graph.groups) {
    for (const instanceId of group.instanceIds) {
      if (!ownerByInstanceId.has(instanceId)) ownerByInstanceId.set(instanceId, group.id)
    }
  }
  const known = new Set(graph.instances.map((instance) => instance.id))
  const children: SceneLayoutNode[] = graph.groups.flatMap((group) => {
    const members = group.instanceIds.filter((instanceId) => ownerByInstanceId.get(instanceId) === group.id && known.has(instanceId))
    if (members.length === 0) return []
    return [{ id: groupNodeId(group.id), layoutOptions: { 'elk.padding': '[top=44,left=28,bottom=28,right=28]' }, children: members.map(leaf) }]
  })
  for (const instance of graph.instances) {
    if (!ownerByInstanceId.has(instance.id)) children.push(leaf(instance.id))
  }
  const edges = graph.edges.flatMap((edge) => {
    const source = endpointInstanceId(edge.from)
    const target = endpointInstanceId(edge.to)
    // 出口桩连的是别的场景，跨场景的相对位置归那边管；自环对分层算法也没有信息量。
    if (!source || !target || source === target || !known.has(source) || !known.has(target)) return []
    return [{ id: edge.id, sources: [source], targets: [target] }]
  })
  return {
    id: graph.sceneId,
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': options.direction === 'down' ? 'DOWN' : 'RIGHT',
      'elk.spacing.nodeNode': String(options.nodeNodeSpacing),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(options.nodeNodeSpacing),
      'elk.margin': '40 40',
      // 连线仍由场景自己绘制，ELK 只用来推节点位置，省掉一半计算也少一半不确定性。
      'elk.edgeRouting': 'NONE',
      'elk.interactiveLayout': 'false',
      ...(children.some((child) => child.children) ? { 'elk.hierarchyHandling': 'INCLUDE_CHILDREN' } : {}),
    },
    children,
    edges,
  }
}

/** 分组容器在 ELK 图里的节点 id，和实例 id 分开命名空间。 */
export function groupNodeId(groupId: string): string {
  return `yscene-group-${groupId}`
}

function collectPositions(nodes: SceneLayoutResultNode[], offsetX: number, offsetY: number, out: Map<string, YScenePoint>): void {
  for (const node of nodes) {
    const nodeX = node?.x
    const nodeY = node?.y
    const x = typeof nodeX === 'number' && Number.isFinite(nodeX) ? nodeX : undefined
    const y = typeof nodeY === 'number' && Number.isFinite(nodeY) ? nodeY : undefined
    const children = node?.children ?? []
    // 容器节点自己不落位，坐标要累加到成员身上；缺坐标按 0 处理，别让整棵子树消失。
    if (children.length > 0) {
      collectPositions(children, offsetX + (x ?? 0), offsetY + (y ?? 0), out)
      continue
    }
    if (!node?.id || x === undefined || y === undefined) continue
    out.set(node.id, { x: offsetX + x, y: offsetY + y })
  }
}

/** 结果 → 实例坐标（含分组容器内的相对偏移）；坐标非法的节点跳过，由调用方保留原摆位。 */
export function readSceneLayoutPositions(result: SceneLayoutResult): Map<string, YScenePoint> {
  const positions = new Map<string, YScenePoint>()
  collectPositions(result.children ?? [], 0, 0, positions)
  return positions
}

/**
 * 把布局结果套在图上：只换实例坐标，其余（模块、分组、连线）原样引用。
 * 返回新的 graph 对象而不是就地改，compose 与依赖清单的输入才能保持「一份图对应一次渲染」。
 */
export function withScenePositions(graph: YSceneGraph, positions: Map<string, YScenePoint>): YSceneGraph {
  if (positions.size === 0) return graph
  let changed = false
  const instances = graph.instances.map((instance) => {
    const position = positions.get(instance.id)
    if (!position || (position.x === instance.position.x && position.y === instance.position.y)) return instance
    changed = true
    return { ...instance, position }
  })
  return changed ? { ...graph, instances } : graph
}
