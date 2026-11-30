import type { SkillManifestEntry } from '../../shared/agentSkillManifest'

/**
 * 安装状态机求值（docs/todo/22 §6.3）：纯函数，输入 = manifest + ledger + 文件集合比较。
 * Modified 判定为文件集合比较：Modified = Changed ∪ Missing ∪ Extra。
 */

export const LEDGER_DIR_NAME = '.yworkbench'
export const LEDGER_FILE_NAME = 'ledger.json'

export type SkillInstallState = 'not_installed' | 'installed' | 'outdated' | 'newer' | 'modified' | 'foreign' | 'partial_uninstall' | 'orphaned'

export interface SkillLedgerFile {
  path: string
  sha256: string
  bytes: number
}

export interface SkillLedger {
  skillId: string
  version: string
  appId: string
  state: 'installed' | 'partial_uninstall'
  sourceVersion?: string
  installedAt: string
  updatedAt: string
  files: SkillLedgerFile[]
  retained: string[]
}

export interface SkillFileComparison {
  changed: string[]
  missing: string[]
  extra: string[]
}

export interface SkillStateInput {
  manifestEntry: SkillManifestEntry | null
  ledger: SkillLedger | null
  directoryExists: boolean
  comparison: SkillFileComparison | null
}

export interface SkillStateResult {
  state: SkillInstallState
  detail: { changed: string[]; missing: string[]; extra: string[] } | null
}

export function evaluateSkillState(input: SkillStateInput): SkillStateResult {
  const { manifestEntry, ledger, directoryExists, comparison } = input
  if (!ledger) {
    if (!directoryExists) return { state: 'not_installed', detail: null }
    return { state: 'foreign', detail: null }
  }
  if (ledger.state === 'partial_uninstall') {
    return { state: 'partial_uninstall', detail: { changed: [], missing: [], extra: ledger.retained } }
  }
  if (!manifestEntry) return { state: 'orphaned', detail: null }

  const compare = compareVersions(ledger.version, manifestEntry.version)
  const dirty = Boolean(comparison && (comparison.changed.length > 0 || comparison.missing.length > 0 || comparison.extra.length > 0))
  if (dirty) {
    return { state: 'modified', detail: comparison }
  }
  if (compare < 0) return { state: 'outdated', detail: null }
  if (compare > 0) return { state: 'newer', detail: null }
  return { state: 'installed', detail: null }
}

export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0)
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return 0
}

export function parseSkillLedger(raw: string): SkillLedger | null {
  try {
    const json: unknown = JSON.parse(raw)
    if (typeof json !== 'object' || json === null) return null
    const value = json as Record<string, unknown>
    if (typeof value.skillId !== 'string' || typeof value.version !== 'string' || !Array.isArray(value.files)) return null
    return {
      skillId: value.skillId,
      version: value.version,
      appId: typeof value.appId === 'string' ? value.appId : '',
      state: value.state === 'partial_uninstall' ? 'partial_uninstall' : 'installed',
      sourceVersion: typeof value.sourceVersion === 'string' ? value.sourceVersion : undefined,
      installedAt: typeof value.installedAt === 'string' ? value.installedAt : '',
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
      files: value.files
        .filter((file): file is Record<string, unknown> => typeof file === 'object' && file !== null)
        .filter((file) => typeof file.path === 'string' && typeof file.sha256 === 'string')
        .map((file) => ({ path: file.path as string, sha256: file.sha256 as string, bytes: typeof file.bytes === 'number' ? file.bytes : 0 })),
      retained: Array.isArray(value.retained) ? value.retained.filter((entry): entry is string => typeof entry === 'string') : [],
    }
  } catch {
    return null
  }
}

/** 动作类命令允许的入口状态（§6.3 允许动作文）。 */
export function assertInstallAllowed(state: SkillInstallState, skillId: string): void {
  if (state === 'installed' || state === 'not_installed') return
  const reason: Record<string, string> = {
    foreign: 'directory exists without a yworkbench ledger',
    modified: 'installed files differ from the ledger',
    newer: 'installed version is newer than the bundled manifest',
    outdated: 'use `yworkbench skill update` instead',
    orphaned: 'skill removed from manifest; use `yworkbench skill uninstall` to clean up',
    partial_uninstall: 'previous uninstall left retained files; run `yworkbench skill cleanup` first',
  }
  throw new SkillStateRejectedError(skillId, state, reason[state] ?? state)
}

export function assertUpdateAllowed(state: SkillInstallState, skillId: string, force: boolean): void {
  if (state === 'outdated') return
  if (state === 'modified' && force) return
  if (state === 'installed') return // no-op
  if (state === 'newer') throw new SkillStateRejectedError(skillId, state, 'installed version is newer than the bundled manifest; upgrade Workbench instead — no automatic downgrade')
  throw new SkillStateRejectedError(skillId, state, state === 'modified' ? 'installed files differ from the ledger; review with `yworkbench skill diff` or pass --force' : `update not applicable in state ${state}`)
}

export class SkillStateRejectedError extends Error {
  constructor(
    readonly skillId: string,
    readonly state: SkillInstallState,
    readonly reason: string,
  ) {
    super(`skill "${skillId}" rejected in state ${state}: ${reason}`)
    this.name = 'SkillStateRejectedError'
  }
}
