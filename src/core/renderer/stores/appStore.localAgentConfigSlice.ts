import type { StateCreator } from 'zustand'
import { normalizeLocalAgentConfig } from '../../shared/localAgent/types'
import type { AppState } from './appStore.types'

export type LocalAgentConfigSlice = Pick<
  AppState,
  'localAgentConfig' | 'localAgentCommandRules' | 'localAgentCommandRulesFile' | 'localAgentCommandRulesProjectId' | 'loadLocalAgentConfig' | 'saveLocalAgentConfig' | 'importLocalAgentModels' | 'loadLocalAgentCommandRules' | 'addLocalAgentCommandRules' | 'removeLocalAgentCommandRule'
>

/**
 * 本机 Agent 的配置与项目级数据（模型、浏览器、命令免问规则、存储入口）。
 *
 * 会话模型（列表 / 正文 / 队列 / 撤销 / 压缩）已迁到 Agent Runtime；
 * 这里只保留不属于会话生命周期的配置项，方便设置页与旧工作台共用。
 */
export const createLocalAgentConfigSlice: StateCreator<AppState, [], [], LocalAgentConfigSlice> = (set, get) => ({
  localAgentConfig: normalizeLocalAgentConfig(undefined),
  localAgentCommandRules: [],
  localAgentCommandRulesFile: '',
  localAgentCommandRulesProjectId: null,

  loadLocalAgentConfig: async () => {
    const config = await window.electronAPI.getLocalAgentConfig()
    set((state) => ({ localAgentConfig: config, config: { ...state.config, localAgent: config } }))
    return config
  },

  saveLocalAgentConfig: async (config) => {
    const saved = await window.electronAPI.saveLocalAgentConfig(config)
    set((state) => ({ localAgentConfig: saved, config: { ...state.config, localAgent: saved } }))
    return saved
  },

  importLocalAgentModels: async (source) => {
    const result = await window.electronAPI.importLocalAgentModels(source)
    set((state) => ({ localAgentConfig: result.config, config: { ...state.config, localAgent: result.config } }))
    return result
  },

  /** 项目命令规则：列表与文件路径都回写 store，设置区与审批卡共用同一份。 */
  loadLocalAgentCommandRules: async (projectId) => {
    try {
      const result = await window.electronAPI.listAgentRuntimeNativeCommandRules(projectId)
      set({ localAgentCommandRules: result.rules, localAgentCommandRulesFile: result.file, localAgentCommandRulesProjectId: projectId })
      return result.rules
    } catch {
      set({ localAgentCommandRules: [], localAgentCommandRulesProjectId: projectId })
      return []
    }
  },

  addLocalAgentCommandRules: async (projectId, rules) => {
    const next = await window.electronAPI.addAgentRuntimeNativeCommandRules(projectId, rules)
    set((state) => ({ localAgentCommandRules: next, ...(state.localAgentCommandRulesProjectId === projectId ? {} : { localAgentCommandRulesProjectId: projectId }) }))
    return next
  },

  removeLocalAgentCommandRule: async (projectId, pattern) => {
    const next = await window.electronAPI.removeAgentRuntimeNativeCommandRule(projectId, pattern)
    set({ localAgentCommandRules: next })
    return next
  },
})
