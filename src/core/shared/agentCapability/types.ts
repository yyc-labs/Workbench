/**
 * 设置页「Agent 能力」面板的跨层契约（docs/todo/22 §11）。
 * state 联合与 application/skill/installer-state 的 SkillInstallState 保持一致；
 * shared 不能依赖 application，所以这里独立声明为线上契约。
 */

export type AgentCapabilitySkillState = 'not_installed' | 'installed' | 'outdated' | 'newer' | 'modified' | 'foreign' | 'partial_uninstall' | 'orphaned'

export type AgentCapabilityScope = 'user' | 'project'

export interface AgentCapabilityEnvOption {
  /** 'windows' | `wsl:${distro}` */
  id: string
  label: string
}

export interface AgentCapabilitySkillRow {
  skillId: string
  state: AgentCapabilitySkillState
  installedVersion: string | null
  manifestVersion: string
  changedCount: number
  missingCount: number
  extraCount: number
  /** manifest.summary 双语简介（列表行展示）。 */
  summary?: { zh: string; en: string }
  /** manifest.files 数量（展开区提示规模）。 */
  fileCount?: number
}

export interface AgentCapabilitySkillDocRequest {
  skillId: string
}

export interface AgentCapabilitySkillDocResult {
  found: boolean
  /** 入口文件（SKILL.md）文本，超长截断；读不到为 null。 */
  markdown: string | null
  /** manifest 声明的文件模式列表。 */
  files: string[]
  /** 读取失败原因（可选，展示在展开区）。 */
  error?: string
}

export interface AgentCapabilityTargetRow {
  agent: string
  /** provisional 目标仅提示，不引导 GUI 安装（§16.2）。 */
  confidence: 'verified' | 'provisional'
  agentSkillDir: string
  executablePath: string | null
  skills: AgentCapabilitySkillRow[]
}

export interface AgentCapabilityMatrixResult {
  envId: string
  scope: AgentCapabilityScope
  /** scope=project 时解析后的项目根（目标环境内路径）。 */
  projectRoot: string | null
  skillsRoot: string
  targets: AgentCapabilityTargetRow[]
}

export interface AgentCapabilityMatrixRequest {
  envId: string
  scope: AgentCapabilityScope
  projectPath?: string
}

export interface AgentCapabilityActionRequest {
  envId: string
  scope: AgentCapabilityScope
  projectPath?: string
  agent: string
  skillId: string
}

export interface AgentCapabilityActionResult {
  skillId: string
  state: AgentCapabilitySkillState
  noop: boolean
}

/** 应用内置的 CLI 离线安装源（构建脚本产出的 out/yworkbench → resources/yworkbench）。 */
export interface AgentCapabilityCliPackageInfo {
  /** 目录内 package.json + bin 入口齐全，可直接 npm install -g。 */
  ready: boolean
  version: string | null
  /** 目标机器上的安装包目录（Windows 原生路径）。 */
  dir: string
  /** 可直接粘贴到终端的安装命令。 */
  command: string
  /** ready=false 时说明缺什么，供面板提示。 */
  missing?: string
}

export function toAgentCapabilitySkillRow(entry: { skillId: string; state: AgentCapabilitySkillState; installedVersion: string | null; manifestVersion: string | null; detail: { changed: string[]; missing: string[]; extra: string[] } | null }): AgentCapabilitySkillRow {
  return {
    skillId: entry.skillId,
    state: entry.state,
    installedVersion: entry.installedVersion,
    manifestVersion: entry.manifestVersion ?? '',
    changedCount: entry.detail?.changed.length ?? 0,
    missingCount: entry.detail?.missing.length ?? 0,
    extraCount: entry.detail?.extra.length ?? 0,
  }
}
