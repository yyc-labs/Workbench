import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type { AiCommitTaskSnapshot, AiCommitUndoState } from '../../shared/types'

interface AiCommitRegistry {
  entries: Record<string, AiCommitTaskSnapshot>
}

const REGISTRY_FILE = 'ai-commit-registry.json'
const MAX_OUTPUT_CHARS = 300_000
const REGISTRY_FLUSH_DEBOUNCE_MS = 250
/**
 * 常驻条目上限：每个条目自带最长 300k 字符的 output，全量常驻在项目多的机器上很吃内存。
 * 运行中的任务永不淘汰（UI 要看实时日志），剩下的按 updatedAt 保留最近若干条；
 * 被淘汰的旧条目本来就只是历史回看，磁盘上也不再重新膨胀。
 */
const MAX_ENTRIES = 40
/** 已结束条目的 output 只保留最近这么多条，更早的只留状态（撤销窗口已过期，日志没用了）。 */
const MAX_FINISHED_OUTPUT_ENTRIES = 8

function isActiveStatus(status: AiCommitTaskSnapshot['status']): boolean {
  return status === 'running'
}

/** 淘汰：运行中的全留，其余按 updatedAt 取最近，并对更早的已结束条目清空 output。 */
function pruneRegistry(registry: AiCommitRegistry): AiCommitRegistry {
  const entries = Object.entries(registry.entries)
  if (entries.length <= MAX_ENTRIES) {
    return { entries: trimFinishedOutputs(registry.entries) }
  }

  const active = entries.filter(([, entry]) => isActiveStatus(entry.status))
  const inactive = entries.filter(([, entry]) => !isActiveStatus(entry.status)).sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
  const kept = new Map<string, AiCommitTaskSnapshot>(active)
  for (const [projectId, entry] of inactive) {
    if (kept.size >= MAX_ENTRIES) break
    kept.set(projectId, entry)
  }
  return { entries: trimFinishedOutputs(Object.fromEntries(kept)) }
}

function trimFinishedOutputs(entries: Record<string, AiCommitTaskSnapshot>): Record<string, AiCommitTaskSnapshot> {
  const finished = Object.entries(entries)
    .filter(([, entry]) => !isActiveStatus(entry.status) && entry.output.length > 0)
    .sort((a, b) => (b[1].updatedAt ?? 0) - (a[1].updatedAt ?? 0))
  if (finished.length <= MAX_FINISHED_OUTPUT_ENTRIES) return entries

  const out = { ...entries }
  for (const [projectId, entry] of finished.slice(MAX_FINISHED_OUTPUT_ENTRIES)) {
    out[projectId] = { ...entry, output: '' }
  }
  return out
}

let registryCache: AiCommitRegistry | null = null
let registryDirty = false
let flushTimer: NodeJS.Timeout | null = null

function getRegistryPath(): string {
  return join(app.getPath('userData'), REGISTRY_FILE)
}

function normalizeUndoState(entry: AiCommitTaskSnapshot): AiCommitUndoState | undefined {
  const undo = entry.undo
  if (!undo || !undo.afterHead || !undo.repoRoot || !undo.runId) return undefined

  const now = Date.now()
  const status = undo.status === 'closed' || undo.status === 'expired' || undo.status === 'undone' ? undo.status : 'available'
  const expiresAt = Number.isFinite(undo.expiresAt) ? undo.expiresAt : now
  const authStartedAt = status === 'available' && Number.isFinite(undo.authStartedAt) ? undo.authStartedAt : undefined
  const authExpiresAtValue = Number.isFinite(undo.authExpiresAt) ? undo.authExpiresAt : undefined
  const authExpiresAt = status === 'available' && authExpiresAtValue !== undefined && authExpiresAtValue > expiresAt ? authExpiresAtValue : undefined
  return {
    ...undo,
    commitCount: Math.max(1, Math.trunc(Number.isFinite(undo.commitCount) ? undo.commitCount : 1)),
    createdAt: Number.isFinite(undo.createdAt) ? undo.createdAt : (entry.finishedAt ?? entry.updatedAt ?? now),
    expiresAt,
    authStartedAt,
    authExpiresAt,
    status,
    closedAt: Number.isFinite(undo.closedAt) ? undo.closedAt : status === 'available' ? undefined : (entry.finishedAt ?? entry.updatedAt ?? now),
  }
}

function normalizeEntry(entry: AiCommitTaskSnapshot): AiCommitTaskSnapshot {
  const legacyEntry = entry as AiCommitTaskSnapshot & { projectPath?: string }
  return {
    ...entry,
    repoRoot: entry.repoRoot || legacyEntry.projectPath || '',
    output: trimOutput(entry.output || ''),
    updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
    startedAt: Number.isFinite(entry.startedAt) ? entry.startedAt : Date.now(),
    undo: normalizeUndoState(entry),
  }
}

function trimOutput(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output
  return output.slice(output.length - MAX_OUTPUT_CHARS)
}

function loadRegistryFromDisk(): AiCommitRegistry {
  const filePath = getRegistryPath()
  try {
    const raw = readFileSync(filePath, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<AiCommitRegistry>
    const entries = parsed.entries && typeof parsed.entries === 'object' ? Object.fromEntries(Object.entries(parsed.entries).map(([projectId, entry]) => [projectId, normalizeEntry(entry as AiCommitTaskSnapshot)])) : {}

    return { entries: pruneRegistry({ entries }).entries }
  } catch {
    return { entries: {} }
  }
}

function saveRegistryToDisk(registry: AiCommitRegistry): void {
  const filePath = getRegistryPath()
  const dir = dirname(filePath)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  writeFileSync(filePath, JSON.stringify(registry, null, 2), 'utf-8')
}

function ensureRegistryLoaded(): AiCommitRegistry {
  if (!registryCache) {
    registryCache = loadRegistryFromDisk()
  }
  return registryCache
}

function clearFlushTimer(): void {
  if (!flushTimer) return
  clearTimeout(flushTimer)
  flushTimer = null
}

function scheduleRegistryFlush(): void {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    flushAiCommitRegistry()
  }, REGISTRY_FLUSH_DEBOUNCE_MS)
  flushTimer.unref?.()
}

function persistRegistry(registry: AiCommitRegistry, immediate: boolean): void {
  registryCache = pruneRegistry(registry)
  registryDirty = true

  if (immediate) {
    flushAiCommitRegistry()
    return
  }

  scheduleRegistryFlush()
}

export function getAiCommitTask(projectId: string): AiCommitTaskSnapshot | undefined {
  return ensureRegistryLoaded().entries[projectId]
}

export function upsertAiCommitTask(task: AiCommitTaskSnapshot): AiCommitTaskSnapshot {
  const registry = ensureRegistryLoaded()
  const normalized = normalizeEntry(task)
  registry.entries[task.projectId] = normalized
  persistRegistry(registry, true)
  return normalized
}

export function appendAiCommitTaskOutput(projectId: string, chunk: string): AiCommitTaskSnapshot | undefined {
  const registry = ensureRegistryLoaded()
  const task = registry.entries[projectId]
  if (!task) return undefined

  const next: AiCommitTaskSnapshot = {
    ...task,
    output: trimOutput((task.output || '') + chunk),
    updatedAt: Date.now(),
  }

  registry.entries[projectId] = next
  persistRegistry(registry, false)
  return next
}

export function flushAiCommitRegistry(): void {
  clearFlushTimer()
  if (!registryDirty || !registryCache) return
  saveRegistryToDisk(registryCache)
  registryDirty = false
}
