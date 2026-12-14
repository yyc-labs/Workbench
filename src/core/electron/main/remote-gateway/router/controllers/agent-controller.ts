import type { RemoteRouterDeps } from '../context'

/**
 * 只下发可展示字段：凭据、baseUrl、环境变量名一律不出网。
 * `enabled === false` 的模型保留在列表里（手机会灰掉），因为电脑端也允许人工启用。
 */
export function listModels(deps: RemoteRouterDeps) {
  const config = deps.loadConfig()
  const models = (config.localAgent?.models ?? []).map((model) => ({
    id: model.id,
    name: model.name || model.model || model.id,
    ...(model.protocol ? { protocol: model.protocol } : {}),
    ...(model.model ? { model: model.model } : {}),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.supportsVision === undefined ? {} : { supportsVision: model.supportsVision }),
    ...(model.enabled === undefined ? {} : { enabled: model.enabled }),
  }))
  return { models, activeModelId: config.localAgent?.activeModelId ?? null }
}
