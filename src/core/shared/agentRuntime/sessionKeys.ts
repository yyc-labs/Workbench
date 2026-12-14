/**
 * 会话/连接身份与存储路径规则（纯函数，docs/reference/agent-runtime-architecture.md §4.1）。
 *
 * shared 同时被 tsconfig.web 编译（types: []），因此这里不引 `node:crypto`；
 * SHA-256 用纯 TS 实现，保证主进程 / renderer / 手机算出同一个摘要。
 * 目录段使用哈希而不是 Agent 原始 id：外部 Agent 的 sessionId 不可信，不能直接当路径。
 */
import type { AgentConnectionKey, AgentSessionRef } from './types'

// ── SHA-256（UTF-8 字符串 → 小写十六进制） ───────────────────

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits))
}

export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const blockCount = (bytes.length + 9 + 63) >> 6
  const padded = new Uint8Array(blockCount << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  const bitLength = bytes.length * 8
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000))
  view.setUint32(padded.length - 4, bitLength >>> 0)

  const hash = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const schedule = new Uint32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1) schedule[index] = view.getUint32(offset + index * 4)
    for (let index = 16; index < 64; index += 1) {
      const s0 = rotr(schedule[index - 15], 7) ^ rotr(schedule[index - 15], 18) ^ (schedule[index - 15] >>> 3)
      const s1 = rotr(schedule[index - 2], 17) ^ rotr(schedule[index - 2], 19) ^ (schedule[index - 2] >>> 10)
      schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) >>> 0
    }
    let a = hash[0]
    let b = hash[1]
    let c = hash[2]
    let d = hash[3]
    let e = hash[4]
    let f = hash[5]
    let g = hash[6]
    let h = hash[7]
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const choose = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choose + SHA256_K[index] + schedule[index]) >>> 0
      const sum0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }
  let digest = ''
  for (const word of hash) digest += word.toString(16).padStart(8, '0')
  return digest
}

// ── 规范化复合键 ────────────────────────────────────────────

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function normalizeOptionalId(value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed ? trimmed : null
}

export function normalizeSessionRef(ref: AgentSessionRef): AgentSessionRef {
  const agentId = ref.agentId.trim()
  const connectionId = ref.connectionId.trim()
  const sessionId = ref.sessionId.trim()
  if (!agentId || !connectionId || !sessionId) {
    throw new Error('AgentSessionRef requires non-empty agentId, connectionId and sessionId')
  }
  return { agentId, connectionId, projectId: normalizeOptionalId(ref.projectId), sessionId }
}

/** 会话 Map 键：NUL 分隔，避免任何 id 里出现分隔符导致歧义。 */
export function sessionRefKey(ref: AgentSessionRef): string {
  const normalized = normalizeSessionRef(ref)
  return [normalized.agentId, normalized.connectionId, normalized.projectId ?? '', normalized.sessionId].join('\u0000')
}

export function sessionRefsEqual(left: AgentSessionRef, right: AgentSessionRef): boolean {
  return sessionRefKey(left) === sessionRefKey(right)
}

export function dedupeSessionRefs(refs: readonly AgentSessionRef[]): AgentSessionRef[] {
  const seen = new Set<string>()
  const result: AgentSessionRef[] = []
  for (const ref of refs) {
    const key = sessionRefKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalizeSessionRef(ref))
  }
  return result
}

/** 稳定排序：agent → connection → project（null 在前）→ session。 */
export function sortSessionRefs(refs: readonly AgentSessionRef[]): AgentSessionRef[] {
  return refs.map((ref) => normalizeSessionRef(ref)).sort((left, right) => compareText(left.agentId, right.agentId) || compareText(left.connectionId, right.connectionId) || compareText(left.projectId ?? '', right.projectId ?? '') || compareText(left.sessionId, right.sessionId))
}

// ── 连接 id 与配置指纹 ──────────────────────────────────────

type JsonRecord = Record<string, unknown>

function isPlainRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 确定性 JSON：对象键排序、跳过 undefined、数组内 undefined 记 null。 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value) ?? 'null'
  if (typeof value === 'string') return JSON.stringify(value) ?? '""'
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`
  if (isPlainRecord(value)) {
    const entries = Object.keys(value)
      .sort(compareText)
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    return `{${entries.join(',')}}`
  }
  throw new Error(`canonicalJson does not support ${typeof value}`)
}

export function normalizeConnectionKey(key: AgentConnectionKey): AgentConnectionKey {
  const agentId = key.agentId.trim()
  const cwd = key.cwd.trim()
  if (!agentId || !cwd) throw new Error('AgentConnectionKey requires non-empty agentId and cwd')
  return {
    agentId,
    projectId: normalizeOptionalId(key.projectId),
    env: key.env.kind === 'wsl' ? { kind: 'wsl', distro: key.env.distro.trim() } : { kind: 'windows' },
    cwd,
    configFingerprint: key.configFingerprint.trim(),
  }
}

const WINDOWS_RESERVED_SEGMENT = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const INVALID_SEGMENT_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g

export interface SafeSegmentOptions {
  /** 最大长度（Windows 名 255 bytes 预留余量），默认 64 */
  maxLength?: number
  /** 空值兜底，默认 `_` */
  fallback?: string
}

/**
 * 安全路径段：去掉分隔符与控制字符、结尾点与空格、Windows 保留名，并限制长度。
 * 超长时保留可读前缀 + 摘要后缀，降低截断碰撞。
 */
export function safeSegment(input: string, options: SafeSegmentOptions = {}): string {
  const maxLength = Math.max(8, Math.floor(options.maxLength ?? 64))
  const fallback = options.fallback ?? '_'
  const raw = String(input ?? '').trim()
  let value = raw.replace(INVALID_SEGMENT_CHARS, '_').replace(/[. ]+$/, '')
  if (value === '' || value === '.' || value === '..') value = fallback
  if (WINDOWS_RESERVED_SEGMENT.test(value)) value = `_${value}`
  if (value.length > maxLength) {
    const suffix = sha256Hex(raw).slice(0, 8)
    value = `${value.slice(0, maxLength - suffix.length - 1)}-${suffix}`
  }
  return value
}

/** 连接 id：可读 agent 前缀 + canonical key 的 SHA-256 短前缀，进程退出后仍可定位历史会话。 */
export function deriveConnectionId(key: AgentConnectionKey): string {
  const normalized = normalizeConnectionKey(key)
  const prefix = safeSegment(normalized.agentId, { maxLength: 32, fallback: 'agent' }).toLowerCase()
  return `${prefix}-${sha256Hex(canonicalJson(normalized)).slice(0, 16)}`
}

/** 存储目录末段：sha256(connectionId + NUL + sessionId) 前 32 位，不使用原始 id。 */
export function sessionStorageSegment(ref: AgentSessionRef): string {
  const normalized = normalizeSessionRef(ref)
  return sha256Hex(`${normalized.connectionId}\u0000${normalized.sessionId}`).slice(0, 32)
}

/**
 * 会话存储相对路径：`safe(agentId)/safe(projectId | _unknown)/<hash>`。
 * 调用方与数据根拼接；原始 id 只写 meta.json。
 */
export function sessionStoragePath(ref: AgentSessionRef): string {
  const normalized = normalizeSessionRef(ref)
  return [safeSegment(normalized.agentId), safeSegment(normalized.projectId ?? '_unknown'), sessionStorageSegment(normalized)].join('/')
}

/** 子会话引用：继承父会话的 agent / connection / project，只替换 sessionId。 */
export function childSessionRef(parent: AgentSessionRef, childSessionId: string): AgentSessionRef {
  return normalizeSessionRef({ ...parent, sessionId: childSessionId })
}
