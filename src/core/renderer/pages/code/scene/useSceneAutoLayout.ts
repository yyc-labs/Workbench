import { useEffect, useMemo, useRef, useState } from 'react'
import type { ELK } from 'elkjs/lib/elk-api'
import { resolveInstanceSize, type SceneInstanceState } from '../../../../domain/yscene/compose'
import { buildSceneLayoutInput, readSceneLayoutPositions, withScenePositions } from '../../../../domain/yscene/layout'
import type { YSceneEdgeEndpoint, YSceneGraph, YScenePoint, YSceneSize } from '../../../../domain/yscene/types'

/**
 * `scene.layout.mode = "auto"` 的异步接线。
 *
 * ELK 只在场景真的要用自动布局时才动态加载，域层保持纯函数；布局完成之前先画作者写的
 * `position`，跑完再整体换成推出来的坐标，所以首帧不会出现「空画布等引擎」。
 * 引擎结果按「实例尺寸 + 连线拓扑」这份签名缓存：改文案、改配色不会重排，模块尺寸落定才会。
 */

export type SceneAutoLayoutStatus = 'idle' | 'running' | 'ready' | 'failed'

type UseSceneAutoLayoutInput = {
  graph: YSceneGraph | null
  stateByInstanceId: Map<string, SceneInstanceState>
}

export type SceneAutoLayoutState = {
  /** 已套用自动坐标的图；manual 模式就是原图。 */
  graph: YSceneGraph | null
  status: SceneAutoLayoutStatus
  /** 失败原因，供诊断卡显示；成功后清空。 */
  error: string | null
}

let elkPromise: Promise<ELK> | null = null

function loadElk() {
  if (!elkPromise) {
    elkPromise = import('elkjs/lib/elk.bundled.js').then((module) => new module.default())
  }
  return elkPromise
}

function endpointKey(endpoint: YSceneEdgeEndpoint): string {
  return endpoint.kind === 'port' ? `${endpoint.instanceId}:${endpoint.portId}` : `scene:${endpoint.scenePath}`
}

export function useSceneAutoLayout({ graph, stateByInstanceId }: UseSceneAutoLayoutInput): SceneAutoLayoutState {
  const [positions, setPositions] = useState<Map<string, YScenePoint>>(() => new Map())
  const [status, setStatus] = useState<SceneAutoLayoutStatus>('idle')
  const [error, setError] = useState<string | null>(null)
  const sequenceRef = useRef(0)

  const auto = graph?.layoutMode === 'auto'
  const modulesById = useMemo(() => (graph ? new Map(graph.modules.map((module) => [module.id, module])) : null), [graph])

  const sizesByInstanceId = useMemo(() => {
    const sizes = new Map<string, YSceneSize>()
    if (!graph || !modulesById) return sizes
    for (const instance of graph.instances) {
      sizes.set(instance.id, resolveInstanceSize(instance, modulesById.get(instance.moduleId), stateByInstanceId.get(instance.id)).size)
    }
    return sizes
  }, [graph, modulesById, stateByInstanceId])

  const settled = useMemo(() => (graph ? graph.instances.every((instance) => stateByInstanceId.get(instance.id)?.status !== 'loading') : false), [graph, stateByInstanceId])

  const signature = useMemo(() => {
    if (!graph || !auto) return ''
    const nodes = Array.from(sizesByInstanceId, ([instanceId, size]) => `${instanceId}\u0000${Math.round(size.width)}\u0000${Math.round(size.height)}`).sort()
    const edges = graph.edges.map((edge) => `${edge.id}\u0000${endpointKey(edge.from)}\u0000${endpointKey(edge.to)}`).sort()
    return [graph.sceneId, graph.autoLayout?.direction ?? '', graph.autoLayout?.nodeNodeSpacing ?? '', nodes.join('|'), edges.join('|')].join('#')
  }, [auto, graph, sizesByInstanceId])

  useEffect(() => {
    sequenceRef.current += 1
    if (!auto || !graph) {
      setPositions(new Map())
      setStatus('idle')
      setError(null)
      return
    }
    if (!settled) {
      setStatus('running')
      return
    }
    const sequence = sequenceRef.current
    setStatus('running')
    void (async () => {
      try {
        const elk = await loadElk()
        const result = await elk.layout(buildSceneLayoutInput(graph, sizesByInstanceId))
        if (sequence !== sequenceRef.current) return
        const next = readSceneLayoutPositions(result)
        setPositions(next)
        setStatus(next.size > 0 ? 'ready' : 'failed')
        setError(next.size > 0 ? null : 'ELK returned no node positions')
      } catch (layoutError) {
        if (sequence !== sequenceRef.current) return
        setStatus('failed')
        setError(layoutError instanceof Error ? layoutError.message : String(layoutError))
      }
    })()
  }, [auto, graph, settled, signature, sizesByInstanceId])

  const layoutedGraph = useMemo(() => (auto && graph ? withScenePositions(graph, positions) : graph), [auto, graph, positions])

  return { graph: layoutedGraph, status, error }
}
