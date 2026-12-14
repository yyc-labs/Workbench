/**
 * Agent Runtime 共享契约入口（docs/reference/agent-runtime-architecture.md §4）。
 *
 * 桌面 main/renderer 与手机端共用同一份能力门控、事件归约与会话身份规则；
 * 这里只做无副作用导出，不引入 Electron / 主进程能力。
 */
export * from './capabilities'
export * from './contentBlocks'
export * from './eventEnvelope'
export * from './eventMapping'
export * from './repository'
export * from './runtimeApi'
export * from './runtimeUi'
export * from './sessionKeys'
export * from './threadProjection'
export * from './types'
