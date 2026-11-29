/**
 * Provider admin service (plan 20 stage 8 management UI): list / enable /
 * disable / remove declarative providers living in
 * userData/agent-history/providers/. Enabled state is the file suffix itself
 * (`*.provider.json` vs `*.provider.json.disabled`), so the startup loader and
 * this service never diverge. Built-in providers are read-only here.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_HISTORY_AGENTS, agentHistoryAgentLabel } from '../../../shared/types/agentHistory'
import type { AgentHistoryProviderAdminResult, AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import { resolveAgentLaunchTemplate } from './agent-launch'
import type { AgentHistoryProviderRegistry } from './provider-registry'
import { createDynamicAgentHistoryProvider, type DynamicProviderConfig, validateDynamicProviderConfig } from './providers/dynamic/dynamic-provider'

const SUFFIX = '.provider.json'
const DISABLED_SUFFIX = '.provider.json.disabled'

interface DynamicFileEntry {
  file: string
  fileName: string
  enabled: boolean
  config: DynamicProviderConfig | null
  invalidReason: string | null
}

export interface AgentHistoryProviderAdminService {
  list(): AgentHistoryProviderInfo[]
  setEnabled(id: string, enabled: boolean): AgentHistoryProviderAdminResult
  remove(id: string): AgentHistoryProviderAdminResult
  getDir(): string
}

export function createAgentHistoryProviderAdmin(deps: { storageDir: () => string; registry: AgentHistoryProviderRegistry; loaderDeps: { getHomeDir: () => string; getWslHomeDir: () => Promise<string | null> } }): AgentHistoryProviderAdminService {
  const dir = () => join(deps.storageDir(), 'agent-history', 'providers')

  function readDynamicFiles(): DynamicFileEntry[] {
    const root = dir()
    if (!existsSync(root)) return []
    const entries: DynamicFileEntry[] = []
    for (const fileName of readdirSync(root)) {
      const enabled = fileName.endsWith(SUFFIX)
      if (!enabled && !fileName.endsWith(DISABLED_SUFFIX)) continue
      let config: DynamicProviderConfig | null = null
      let invalidReason: string | null = null
      try {
        const validation = validateDynamicProviderConfig(JSON.parse(readFileSync(join(root, fileName), 'utf8')))
        if (validation.ok) config = validation.config
        else invalidReason = validation.reason
      } catch (error) {
        invalidReason = error instanceof Error ? error.message : 'read failed'
      }
      entries.push({ file: join(root, fileName), fileName, enabled, config, invalidReason })
    }
    return entries
  }

  function infoFrom(entry: DynamicFileEntry): AgentHistoryProviderInfo {
    const launch = entry.config?.launch
    return {
      id: entry.config?.id ?? entry.fileName,
      name: entry.config?.name ?? entry.fileName,
      builtin: false,
      enabled: entry.enabled && entry.config !== null,
      file: entry.fileName,
      invalidReason: entry.invalidReason,
      // 续聊要能力已声明且知道续聊参数；沿用旧的 resume 段作为等价的续聊声明。
      resumeSupported: Boolean(entry.config?.capabilities.nativeResume && (launch?.resumeArgs ?? entry.config.resume)),
      // 动态 provider 没声明 launch 时仍按「id 即命令」兜底，所以只有内置的显式 null 才算拉不起来。
      launchSupported: true,
      autoApproveSupported: Boolean(launch?.autoApproveArgs),
    }
  }

  function list(): AgentHistoryProviderInfo[] {
    const dynamicFiles = readDynamicFiles()
    const duplicates = new Map<string, number>()
    for (const entry of dynamicFiles) {
      if (entry.config) duplicates.set(entry.config.id, (duplicates.get(entry.config.id) ?? 0) + 1)
    }
    const dynamic = dynamicFiles.map((entry) => {
      const info = infoFrom(entry)
      if (info.invalidReason === null && (duplicates.get(info.id) ?? 0) > 1) {
        return { ...info, invalidReason: `duplicate provider id: ${info.id}` }
      }
      return info
    })
    const builtins: AgentHistoryProviderInfo[] = (AGENT_HISTORY_AGENTS as readonly string[]).map((agent) => {
      const provider = deps.registry.find(agent)
      // 走同一个解析器：provider 显式声明 launch: null 时不得回落到内置模板表。
      const launch = resolveAgentLaunchTemplate(agent, deps.registry)
      return {
        id: agent,
        name: agentHistoryAgentLabel(agent),
        builtin: true,
        enabled: true,
        file: null,
        invalidReason: null,
        // 与 resume-service 的放行条件保持一致，否则界面点亮了主进程却回 RESUME_UNSUPPORTED。
        resumeSupported: provider?.capabilities.nativeResume === true && Boolean(launch?.resumeArgs),
        // provider 显式声明 launch: null = 仅桌面端，没有任何命令可拉。
        launchSupported: provider?.launch !== null,
        autoApproveSupported: Boolean(launch?.autoApproveArgs),
      }
    })
    return [...builtins, ...dynamic]
  }

  function syncRegistry() {
    for (const entry of readDynamicFiles()) {
      if (!entry.config) continue
      if (entry.enabled) deps.registry.registerDynamic(createDynamicAgentHistoryProvider(entry.config, deps.loaderDeps))
      else deps.registry.unregisterDynamic(entry.config.id)
    }
  }

  function setEnabled(id: string, enabled: boolean): AgentHistoryProviderAdminResult {
    if ((AGENT_HISTORY_AGENTS as readonly string[]).includes(id)) return { ok: false, reason: 'builtin provider cannot be toggled' }
    const entry = readDynamicFiles().find((item) => item.config?.id === id)
    if (!entry) return { ok: false, reason: 'provider not found' }
    if (!entry.config) return { ok: false, reason: entry.invalidReason ?? 'provider config invalid' }
    if (entry.enabled !== enabled) {
      const target = enabled ? join(dir(), entry.fileName.slice(0, -DISABLED_SUFFIX.length) + SUFFIX) : join(dir(), entry.fileName.slice(0, -SUFFIX.length) + DISABLED_SUFFIX)
      renameSync(entry.file, target)
    }
    syncRegistry()
    return { ok: true, providers: list() }
  }

  function remove(id: string): AgentHistoryProviderAdminResult {
    if ((AGENT_HISTORY_AGENTS as readonly string[]).includes(id)) return { ok: false, reason: 'builtin provider cannot be removed' }
    const files = readDynamicFiles()
    const target = files.find((item) => item.config?.id === id) ?? files.find((item) => item.fileName === `${id}${SUFFIX}` || item.fileName === `${id}${DISABLED_SUFFIX}`)
    if (!target) return { ok: false, reason: 'provider not found' }
    rmSync(target.file, { force: true })
    if (target.config) deps.registry.unregisterDynamic(target.config.id)
    return { ok: true, providers: list() }
  }

  function getDir(): string {
    const root = dir()
    if (!existsSync(root)) mkdirSync(root, { recursive: true })
    return root
  }

  return { list, setEnabled, remove, getDir }
}
