/**
 * 统一会话的选择项投影：模式 / 模型 / 配置项（新建表单与会话输入区共用）。
 *
 * 与桌面同一口径：模型优先取 session/new 声明的 availableModels，其次取配置项里
 * category=model 的 select；都没有清单时只保留当前模型名做只读展示。
 */
import type { AgentConfigOption, AgentSessionMeta } from 'workbench-agent-runtime'
import { isModelConfigOption, visibleConfigOptions } from 'workbench-agent-runtime'

export type RuntimeChoiceOption = { value: string; name: string; description?: string }

export type RuntimeChoice =
  | { kind: 'mode'; label: string; current: string; options: RuntimeChoiceOption[] }
  | { kind: 'model'; label: string; current: string; configId?: string; options: RuntimeChoiceOption[] }
  | { kind: 'config'; id: string; label: string; current: string; options: RuntimeChoiceOption[] }
  | { kind: 'toggle'; id: string; label: string; current: boolean }

export type SelectableChoice = Exclude<RuntimeChoice, { kind: 'toggle' }>

export type RuntimeChoices = {
  choices: RuntimeChoice[]
  /** Agent 只声明了当前模型、没有可选项时的只读展示值。 */
  readonlyModel: string | null
}

function isModelConfig(option: AgentConfigOption): boolean {
  return option.type === 'select' && Boolean(option.options?.length) && isModelConfigOption(option)
}

function choiceName(options: AgentConfigOption['options'], current: string): string {
  return options?.find((choice) => String(choice.value) === current)?.name ?? current
}

export function runtimeChoices(meta: AgentSessionMeta | null | undefined): RuntimeChoices {
  if (!meta) return { choices: [], readonlyModel: null }
  const choices: RuntimeChoice[] = []
  const modes = meta.availableModes ?? []
  if (modes.length > 0) {
    const current = meta.mode ?? modes[0]?.id ?? ''
    choices.push({
      kind: 'mode',
      label: modes.find((mode) => mode.id === current)?.name ?? current,
      current,
      options: modes.map((mode) => ({ value: mode.id, name: mode.name, ...(mode.description ? { description: mode.description } : {}) })),
    })
  }

  const visible = visibleConfigOptions(meta.configOptions ?? [], modes.length > 0)
  const modelConfig = visible.find(isModelConfig) ?? null
  const models = meta.availableModels ?? []
  let readonlyModel: string | null = null
  if (models.length > 0) {
    const current = meta.model ?? models[0]?.id ?? ''
    choices.push({
      kind: 'model',
      label: models.find((model) => model.id === current)?.name ?? current,
      current,
      options: models.map((model) => ({ value: model.id, name: model.name, ...(model.description ? { description: model.description } : {}) })),
    })
  } else if (modelConfig?.options?.length) {
    const current = String(modelConfig.currentValue ?? modelConfig.options[0]?.value ?? '')
    choices.push({
      kind: 'model',
      configId: modelConfig.id,
      label: choiceName(modelConfig.options, current),
      current,
      options: modelConfig.options.map((choice) => ({ value: String(choice.value), name: choice.name, ...(choice.description ? { description: choice.description } : {}) })),
    })
  } else if (meta.model) {
    readonlyModel = meta.model
  }

  for (const option of visible) {
    if (option === modelConfig) continue
    if (option.type === 'select' && option.options?.length) {
      const current = String(option.currentValue ?? option.options[0]?.value ?? '')
      choices.push({
        kind: 'config',
        id: option.id,
        label: choiceName(option.options, current),
        current,
        options: option.options.map((choice) => ({ value: String(choice.value), name: choice.name, ...(choice.description ? { description: choice.description } : {}) })),
      })
    } else if (option.type === 'boolean') {
      choices.push({ kind: 'toggle', id: option.id, label: option.name, current: option.currentValue === true })
    }
  }

  return { choices, readonlyModel }
}

export function runtimeChoiceKey(choice: RuntimeChoice): string {
  if (choice.kind === 'mode') return 'mode'
  if (choice.kind === 'model') return 'model'
  if (choice.kind === 'config') return `config:${choice.id}`
  return `toggle:${choice.id}`
}

/** 选择项对应弹层的标题：配置项用声明名，模式/模型用固定词。 */
export function runtimeChoiceTitle(meta: AgentSessionMeta | null | undefined, choice: RuntimeChoice): string {
  if (choice.kind === 'mode') return '模式'
  if (choice.kind === 'model') return '模型'
  if (choice.kind === 'config') return meta?.configOptions?.find((option) => option.id === choice.id)?.name ?? '配置'
  return choice.label
}
