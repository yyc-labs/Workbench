import type { YSceneEdge, YSceneEvent, YSceneGraph, YSceneInteraction } from '../../../../domain/yscene/types'

/**
 * 场景交互的纯逻辑部分：命中解析、交互匹配、关联集合与引用换算。
 *
 * 模块 SVG 经命名空间化后带着 `data-scene-instance`（实例根）与 `data-element-id`（作者标注的元素）
 * 两类标记，连线另有 `data-scene-edge` 命中层；事件委托只需沿 DOM 往上找这几层，不必为每个节点单独挂监听。
 */

export const SCENE_INSTANCE_ATTRIBUTE = 'data-scene-instance'
export const SCENE_ELEMENT_ATTRIBUTE = 'data-element-id'
/** 连线命中层标记：只有透明粗 path 接受指针，线本身仍画在最底层。 */
export const SCENE_EDGE_ATTRIBUTE = 'data-scene-edge'

export type SceneHitTarget = { instanceId: string; elementId: string | null }

export type SceneInteractionMatch = { interaction: YSceneInteraction; elementId: string | null }

/** 从事件目标向上回溯，取最近的实例根与元素标记。 */
export function resolveSceneHitTarget(node: EventTarget | null): SceneHitTarget | null {
  let current: Element | null = node instanceof Element ? node : null
  let elementId: string | null = null
  let instanceId: string | null = null
  while (current && !(elementId && instanceId)) {
    if (!elementId) elementId = current.getAttribute(SCENE_ELEMENT_ATTRIBUTE)
    if (!instanceId) instanceId = current.getAttribute(SCENE_INSTANCE_ATTRIBUTE)
    current = current.parentElement
  }
  if (!instanceId) return null
  return { instanceId, elementId }
}

/** 连线命中测试：沿 DOM 往上找最近的连线标记，拿不到就是没点在线上。 */
export function resolveSceneEdgeId(node: EventTarget | null): string | null {
  let current: Element | null = node instanceof Element ? node : null
  while (current) {
    const edgeId = current.getAttribute(SCENE_EDGE_ATTRIBUTE)
    if (edgeId) return edgeId
    current = current.parentElement
  }
  return null
}

/**
 * 同一目标同一事件可以挂多条交互（例如点击既提示又跳转）。
 * 元素级声明比实例级更具体：命中元素时只跑元素级，避免实例级兜底把动作重复一遍。
 */
export function matchSceneInteractions(graph: YSceneGraph, hit: SceneHitTarget | null, event: YSceneEvent): SceneInteractionMatch[] {
  if (!hit) return []
  const elementScoped: SceneInteractionMatch[] = []
  const instanceScoped: SceneInteractionMatch[] = []
  for (const interaction of graph.interactions) {
    if (interaction.event !== event) continue
    if (interaction.target.instanceId !== hit.instanceId) continue
    if (interaction.target.elementId === null) {
      instanceScoped.push({ interaction, elementId: hit.elementId })
      continue
    }
    if (interaction.target.elementId === hit.elementId) elementScoped.push({ interaction, elementId: hit.elementId })
  }
  return elementScoped.length > 0 ? elementScoped : instanceScoped
}

/** hover 去重用：同一实例同一元素之间的鼠标移动不应重复触发 hover 动作。 */
export function sceneHitKey(hit: SceneHitTarget | null): string | null {
  if (!hit) return null
  return hit.elementId ? `${hit.instanceId}#${hit.elementId}` : hit.instanceId
}

/** 连线落在本场景内的实例端点：出口桩那一端属于另一个场景，这里不认领。 */
export function sceneEdgeInstanceIds(edge: YSceneEdge): string[] {
  return [edge.from, edge.to].flatMap((endpoint) => (endpoint.kind === 'port' ? [endpoint.instanceId] : []))
}

/** 同一端口挂了几条跨场景桩：高亮判断只看本场景这一端。 */
export function sceneEdgeTouchesInstance(edge: YSceneEdge, instanceId: string): boolean {
  return sceneEdgeInstanceIds(edge).includes(instanceId)
}

/** highlight-related 的关联集：本实例 + 直连对端实例（连线端点由场景而非 SVG 掌握）。 */
export function sceneRelatedInstanceIds(graph: YSceneGraph, instanceId: string): Set<string> {
  const related = new Set<string>([instanceId])
  for (const edge of graph.edges) {
    // 两端都是本场景实例才算「直连」：出口桩的对端不在这张图上，高亮不了。
    if (edge.from.kind !== 'port' || edge.to.kind !== 'port') continue
    if (edge.from.instanceId === instanceId) related.add(edge.to.instanceId)
    else if (edge.to.instanceId === instanceId) related.add(edge.from.instanceId)
  }
  return related
}
