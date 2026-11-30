import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SceneInstanceState } from '../../../../domain/yscene/compose'
import type { SceneResource, YSceneGraph } from '../../../../domain/yscene/types'
import { loadSceneModule } from './module/loaders'
import type { SceneModuleAsset } from './svg/svg-loader'

/**
 * 场景模块的加载与增量重载。
 *
 * 以「实例」为状态粒度（同一模块可被多次摆位，每个实例的 ID 命名空间不同），
 * 外部改动只重读命中的那几个实例，其余保持原对象引用，缩放/平移与已渲染 DOM 都不受影响。
 * 具体用哪条管线由模块类型决定（见 module/loaders.ts 的注册表）。
 */

type UseSceneModulesInput = {
  projectPath: string
  graph: YSceneGraph | null
  /** 场景依赖清单（来自 collectSceneResources）：这里只取 kind 为 module 的项。 */
  resources: SceneResource[]
  /** 主题切换要让 mermaid 模块重渲染，SVG/文本模块靠内容哈希自动跳过。 */
  themeMode: 'light' | 'dark'
}

export type SceneModulesState = {
  stateByInstanceId: Map<string, SceneInstanceState>
  /** 手动「重新加载模块」：整场景重读一次，供工具栏显式刷新用。 */
  reloadAll: () => void
  isBusy: boolean
}

type LoadTarget = { instanceId: string; moduleId: string }

/** 内容未变则复用旧 asset 对象，避免 React 重写 innerHTML 打断已渲染的模块。 */
function reuseIfUnchanged(previous: SceneInstanceState | undefined, asset: SceneModuleAsset): SceneInstanceState {
  if (previous?.status === 'ready' && previous.asset.hash === asset.hash) return previous
  return { status: 'ready', asset }
}

export function useSceneModules({ projectPath, graph, resources, themeMode }: UseSceneModulesInput): SceneModulesState {
  const [states, setStates] = useState<Record<string, SceneInstanceState>>({})
  const [reloadTick, setReloadTick] = useState(0)
  const requestSeqRef = useRef(0)
  const graphRef = useRef(graph)
  graphRef.current = graph
  const statesRef = useRef(states)
  statesRef.current = states

  // 依赖只到「实例 ↔ 模块」这一粒度：改标题、改交互文案不应触发整盘重载。
  const instanceSignature = useMemo(() => (graph ? graph.instances.map((instance) => `${instance.id}\u0000${instance.moduleId}`).join('|') : ''), [graph])
  // 模块路径以依赖清单为准，但仍只取「被实例用到」的那些：没上屏的格子不该占监听。
  const moduleSrcSignature = useMemo(() => {
    if (!graph) return ''
    const srcById = new Map(graph.modules.map((module) => [module.id, module.src]))
    const used = new Set(graph.instances.map((instance) => srcById.get(instance.moduleId)))
    const paths = resources.filter((resource) => resource.kind === 'module' && used.has(resource.path)).map((resource) => resource.path)
    return Array.from(new Set(paths)).join('|')
  }, [graph, resources])

  const applyResults = useCallback((entries: Array<{ instanceId: string; state: SceneInstanceState }>) => {
    // 切场景后旧实例的 asset 不再有机会被绘制，留着等于把整段 SVG 文本压在内存里。
    const alive = new Set((graphRef.current?.instances ?? []).map((instance) => instance.id))
    setStates((current) => {
      let changed = false
      const next: Record<string, SceneInstanceState> = {}
      for (const [instanceId, state] of Object.entries(current)) {
        if (!alive.has(instanceId)) {
          changed = true
          continue
        }
        next[instanceId] = state
      }
      for (const entry of entries) {
        if (next[entry.instanceId] === entry.state) continue
        next[entry.instanceId] = entry.state
        changed = true
      }
      return changed ? next : current
    })
  }, [])

  const loadInstances = useCallback(
    async (targets: LoadTarget[]) => {
      const currentGraph = graphRef.current
      if (!currentGraph || targets.length === 0) return
      const seq = requestSeqRef.current
      const modulesById = new Map(currentGraph.modules.map((module) => [module.id, module]))
      setStates((current) => {
        let changed = false
        const next = { ...current }
        for (const target of targets) {
          if (next[target.instanceId]?.status === 'loading') continue
          next[target.instanceId] = { status: 'loading' }
          changed = true
        }
        return changed ? next : current
      })

      const settled = await Promise.all(
        targets.map(async (target): Promise<{ instanceId: string; state: SceneInstanceState }> => {
          const module = modulesById.get(target.moduleId)
          if (!module) {
            return { instanceId: target.instanceId, state: { status: 'error', failure: { moduleId: target.moduleId, relativePath: '', reason: 'missing', message: `Instance "${target.instanceId}" references module "${target.moduleId}" which is no longer declared` } } }
          }
          const instance = currentGraph.instances.find((entry) => entry.id === target.instanceId)
          const result = await loadSceneModule({ projectPath, module, instanceId: target.instanceId, themeMode, declaredWidth: instance && !instance.sizeDerived ? instance.size.width : null })
          if (result.ok) return { instanceId: target.instanceId, state: reuseIfUnchanged(statesRef.current[target.instanceId], result.asset) }
          return { instanceId: target.instanceId, state: { status: 'error', failure: result.failure } }
        }),
      )
      // 期间切了文件或换了场景：这批结果作废，别覆盖新场景的模块状态。
      if (seq !== requestSeqRef.current) return
      applyResults(settled)
    },
    [applyResults, projectPath, themeMode],
  )

  useEffect(() => {
    requestSeqRef.current += 1
    const currentGraph = graphRef.current
    if (!currentGraph) {
      setStates({})
      return
    }
    void loadInstances(currentGraph.instances.map((instance) => ({ instanceId: instance.id, moduleId: instance.moduleId })))
  }, [instanceSignature, loadInstances, moduleSrcSignature, projectPath, reloadTick])

  // 关注模块文件：外部改一个 SVG 只重读那一个实例，视图缩放与其余模块保持不变。
  useEffect(() => {
    if (!projectPath || moduleSrcSignature.length === 0) return undefined
    const currentGraph = graphRef.current
    if (!currentGraph) return undefined
    const byId = new Map(currentGraph.modules.map((module) => [module.id, module.src]))
    const targetsBySrc = new Map<string, LoadTarget[]>()
    for (const instance of currentGraph.instances) {
      const src = byId.get(instance.moduleId)
      if (!src) continue
      const bucket = targetsBySrc.get(src)
      if (bucket) bucket.push({ instanceId: instance.id, moduleId: instance.moduleId })
      else targetsBySrc.set(src, [{ instanceId: instance.id, moduleId: instance.moduleId }])
    }
    const unsubscribe = window.electronAPI.onProjectFileExternalChange((event) => {
      if (event.projectPath !== projectPath) return
      const targets = targetsBySrc.get(event.relativePath)
      if (!targets || targets.length === 0) return
      void loadInstances(targets)
    })
    return unsubscribe
  }, [loadInstances, moduleSrcSignature, projectPath])

  useEffect(() => {
    if (!projectPath || moduleSrcSignature.length === 0) return undefined
    return window.electronAPI.watchProjectFileContents(projectPath, moduleSrcSignature.split('|'))
  }, [moduleSrcSignature, projectPath])

  const stateByInstanceId = useMemo(() => new Map(Object.entries(states)), [states])
  const isBusy = useMemo(() => Array.from(stateByInstanceId.values()).some((state) => state.status === 'loading'), [stateByInstanceId])
  const reloadAll = useCallback(() => setReloadTick((value) => value + 1), [])

  return { stateByInstanceId, reloadAll, isBusy }
}
