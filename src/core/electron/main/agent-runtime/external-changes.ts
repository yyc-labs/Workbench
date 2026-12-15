/**
 * ACP / 外部会话的「产出 / 审阅」变更推导。
 *
 * 外部 Agent 不走本机 run 的改动日志，只能从快照里的写类工具调用（rawInput）与
 * Host 写入备份反推：备份次数少于写操作次数说明首次写入时目标不存在（新建），
 * 变更行数与 diff 统一由「首次写入前内容 vs 当前磁盘」计算，和审阅详情保持一致。
 */
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import type { AgentHostBackupRecord } from '../../../shared/agentRuntime/runtimeApi'
import type { AgentThreadSnapshot, AgentRuntimeToolInfo } from '../../../shared/agentRuntime/types'
import type { LocalAgentChangeDiffResult, LocalAgentRunChange } from '../../../shared/localAgent/types'

const MAX_TEXT_FILE_BYTES = 4 * 1024 * 1024
const MAX_LCS_CELLS = 400_000
const EDIT_TOOL_NAME = /^(write|edit|multiedit|notebookedit|delete|create_file|str_replace|replace)/i

type ExternalWriteOp = {
  type: 'write' | 'edit' | 'delete'
  at: number
  oldText?: string
  newText?: string
  content?: string
}

type ExternalWriteGroup = {
  rawPath: string
  ops: ExternalWriteOp[]
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function splitLines(text: string): string[] {
  if (!text) return []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** 行级 added / removed 计数；超大片段退化为整段替换，避免 DP 占用过高。 */
export function countLineDiff(before: string, after: string): { added: number; removed: number } {
  const left = splitLines(before)
  const right = splitLines(after)
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1
  let endLeft = left.length - 1
  let endRight = right.length - 1
  while (endLeft >= start && endRight >= start && left[endLeft] === right[endRight]) {
    endLeft -= 1
    endRight -= 1
  }
  const a = left.slice(start, endLeft + 1)
  const b = right.slice(start, endRight + 1)
  if (a.length === 0) return { added: b.length, removed: 0 }
  if (b.length === 0) return { added: 0, removed: a.length }
  if (a.length * b.length > MAX_LCS_CELLS) return { added: b.length, removed: a.length }
  const dp = new Uint32Array(b.length + 1)
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = 0
    for (let j = 1; j <= b.length; j += 1) {
      const previous = dp[j]
      dp[j] = a[i - 1] === b[j - 1] ? diagonal + 1 : Math.max(dp[j], dp[j - 1])
      diagonal = previous
    }
  }
  const common = dp[b.length]
  return { added: b.length - common, removed: a.length - common }
}

function pathKey(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isEditTool(tool: AgentRuntimeToolInfo): boolean {
  if (tool.status !== 'success' && tool.protocolStatus !== 'completed') return false
  if (tool.kind === 'edit' || tool.kind === 'delete') return true
  return EDIT_TOOL_NAME.test(tool.name?.trim() ?? '')
}

function collectWriteGroups(snapshot: AgentThreadSnapshot): Map<string, ExternalWriteGroup> {
  const groups = new Map<string, ExternalWriteGroup>()
  for (const message of snapshot.messages) {
    const tool = message.role === 'tool' ? (message.tool as AgentRuntimeToolInfo | undefined) : undefined
    if (!tool || !isEditTool(tool)) continue
    const input = asRecord(tool.rawInput)
    if (!input) continue
    const rawPath = asString(input.file_path) ?? asString(input.path) ?? asString(tool.target)
    if (!rawPath) continue
    let op: ExternalWriteOp
    if (tool.kind === 'delete') {
      op = { type: 'delete', at: message.at }
    } else if (typeof input.old_string === 'string' || typeof input.new_string === 'string') {
      op = { type: 'edit', at: message.at, oldText: asString(input.old_string) ?? '', newText: asString(input.new_string) ?? '' }
    } else if (typeof input.oldText === 'string' || typeof input.newText === 'string') {
      op = { type: 'edit', at: message.at, oldText: asString(input.oldText) ?? '', newText: asString(input.newText) ?? '' }
    } else if (typeof input.content === 'string') {
      op = { type: 'write', at: message.at, content: input.content }
    } else {
      continue
    }
    const key = pathKey(rawPath)
    const existing = groups.get(key)
    if (existing) existing.ops.push(op)
    else groups.set(key, { rawPath, ops: [op] })
  }
  return groups
}

async function readTextIfPresent(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size > MAX_TEXT_FILE_BYTES) return null
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

function resolveTarget(cwd: string, rawPath: string): { absolute: string; displayPath: string; scope: 'project' | 'absolute' } {
  const absolute = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd || '.', rawPath)
  if (cwd) {
    const rel = relative(resolve(cwd), absolute)
    if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
      return { absolute, displayPath: rel.replace(/\\/g, '/'), scope: 'project' }
    }
  }
  return { absolute, displayPath: absolute.replace(/\\/g, '/'), scope: 'absolute' }
}

function backupsForPath(backups: readonly AgentHostBackupRecord[], absolute: string): AgentHostBackupRecord[] {
  const key = pathKey(absolute)
  return backups
    .filter((record) => pathKey(record.originalPath) === key)
    .slice()
    .sort((left, right) => left.createdAt - right.createdAt)
}

/** 从外部会话快照 + Host 写入备份推导产出/审阅所需的改动列表。 */
export async function collectExternalSessionChanges(snapshot: AgentThreadSnapshot, backups: readonly AgentHostBackupRecord[]): Promise<LocalAgentRunChange[]> {
  const cwd = snapshot.session.cwd ?? ''
  const groups = collectWriteGroups(snapshot)
  const changes: LocalAgentRunChange[] = []
  let seq = 0
  for (const group of groups.values()) {
    const { absolute, displayPath, scope } = resolveTarget(cwd, group.rawPath)
    const records = backupsForPath(backups, absolute)
    const ops = group.ops
    const backupsCount = records.length
    const firstOp = ops[0]
    const created = backupsCount > 0 ? ops.length > backupsCount : firstOp?.type === 'write'
    const modified = await readTextIfPresent(absolute)
    const hasDelete = ops.some((op) => op.type === 'delete')
    const kind: LocalAgentRunChange['kind'] = hasDelete && modified === null ? 'delete' : created ? 'create' : 'overwrite'

    let original: string | null = ''
    if (kind !== 'create') {
      if (records.length > 0) {
        original = await readFile(records[0].backupPath, 'utf8').catch(() => null)
      } else {
        original = null
      }
    }

    let added = 0
    let removed = 0
    if (modified === null) {
      if (kind === 'delete' && original) removed = splitLines(original).length
    } else if (original !== null) {
      const counts = countLineDiff(kind === 'create' ? '' : original, modified)
      added = counts.added
      removed = counts.removed
    } else {
      for (const op of ops) {
        if (op.type === 'write' && op.content !== undefined) added += splitLines(op.content).length
        else if (op.type === 'edit') {
          const counts = countLineDiff(op.oldText ?? '', op.newText ?? '')
          added += counts.added
          removed += counts.removed
        }
      }
    }

    const latestOpAt = ops.reduce((latest, op) => Math.max(latest, op.at), 0)
    const latestBackupAt = records.reduce((latest, record) => Math.max(latest, record.createdAt), 0)
    seq += 1
    changes.push({
      seq,
      scope,
      path: displayPath,
      kind,
      beforeSha: '',
      afterSha: '',
      added,
      removed,
      at: Math.max(latestOpAt, latestBackupAt) || Date.now(),
    })
  }
  return changes
}

/** 审阅详情：首次写入前（最早 Host 备份，新建为空串） vs 当前磁盘文本。 */
export async function computeExternalChangeDiff(input: { cwd?: string; filePath: string; kind: LocalAgentRunChange['kind']; backups: readonly AgentHostBackupRecord[] }): Promise<LocalAgentChangeDiffResult> {
  const cwd = input.cwd ?? ''
  if (!isAbsolute(input.filePath) && !cwd) {
    return { ok: false, error: 'Project path is unavailable', path: input.filePath, kind: input.kind, original: '', backupMissing: false, modified: null, drifted: false }
  }
  const absolute = isAbsolute(input.filePath) ? resolve(input.filePath) : resolve(cwd, input.filePath)
  const records = backupsForPath(input.backups, absolute)
  let original = ''
  let backupMissing = false
  if (input.kind !== 'create') {
    if (records.length > 0) {
      const content = await readFile(records[0].backupPath, 'utf8').catch(() => null)
      if (content === null) backupMissing = true
      else original = content
    } else {
      backupMissing = true
    }
  }
  const modified = await readTextIfPresent(absolute)
  return { ok: true, path: input.filePath, kind: input.kind, original, backupMissing, modified, drifted: false }
}
