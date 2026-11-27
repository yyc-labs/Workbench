/**
 * Provider admin service (plan 20 stage 8 management UI): list / enable /
 * disable / remove declarative providers living in
 * userData/agent-history/providers/. Enabled state is the file suffix itself
 * (`*.provider.json` vs `*.provider.json.disabled`), so the startup loader and
 * this service never diverge. Built-in providers are read-only here.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_HISTORY_AGENTS } from '../../../shared/types/agentHistory'
import type { AgentHistoryProviderAdminResult, AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import { createDynamicAgentHistoryProvider, validateDynamicProviderConfig, type DynamicProviderConfig } from './providers/dynamic/dynamic-provider'
import type { AgentHistoryProviderRegistry } from './provider-registry'

const SUFFIX = '.provider.json'
const DISABLED_SUFFIX = '.provider.json.disabled'

const BUILTIN_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codebuddy: 'CodeBuddy',
  codex: 'Codex',
}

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
    return {
      id: entry.config?.id ?? entry.fileName,
      name: entry.config?.name ?? entry.fileName,
      builtin: false,
      enabled: entry.enabled && entry.config !== null,
      file: entry.fileName,
      invalidReason: entry.invalidReason,
      resumeSupported: entry.config ? entry.config.capabilities.nativeResume && entry.config.resume !== null : false,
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
    const builtins: AgentHistoryProviderInfo[] = (AGENT_HISTORY_AGENTS as readonly string[]).map((agent) => ({
      id: agent,
      name: BUILTIN_LABELS[agent] ?? agent,
      builtin: true,
      enabled: true,
      file: null,
      invalidReason: null,
      resumeSupported: true,
    }))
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
