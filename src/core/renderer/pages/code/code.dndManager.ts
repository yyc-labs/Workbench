import { HTML5Backend } from 'react-dnd-html5-backend'
import { createDragDropManager } from 'dnd-core'

/**
 * react-arborist 的 Tree 默认每个实例自建一个 DndProvider(HTML5Backend)，
 * 在 StrictMode 双挂载 / 路由树与需求页树重叠挂载时会抛 "Cannot have two HTML5 backends at the same time"
 * （react-dnd 14 卸载最后一个 Provider 时只清全局单例、不拆 backend 标记）。
 * 全应用共享同一个 manager，Tree 通过 dndManager 传入复用，backend 只装配一次。
 */
let sharedDndManager: ReturnType<typeof createDragDropManager> | null = null

export function getSharedDndManager() {
  sharedDndManager ??= createDragDropManager(HTML5Backend)
  return sharedDndManager
}
