/**
 * ACP 协议版本协商（docs/reference/agent-runtime-architecture.md §5.3）。
 *
 * 顺序：默认 v1；Adapter 显式开启 v2 时先试 v2，只有 UnsupportedVersion /
 * InvalidInitializeResponse 才回退，其余错误直接失败，避免掩盖真实问题。
 * 进程若在 initialize 完成前退出，用缓存的交换记录做错误分类。
 */
import { JsonRpcError, type JsonRpcErrorPayload } from './jsonrpc'

export const ACP_PROTOCOL_V1 = 1
export const ACP_PROTOCOL_V2 = 2

/** v2 版本不匹配（data.supported 列出可用版本） */
export const ACP_ERROR_VERSION_MISMATCH = -32022

export type ProtocolVersionLabel = 'v1' | 'v2'

export type ProtocolNegotiationFailureKind = 'unsupported-version' | 'invalid-initialize-response' | 'fatal'

export class ProtocolNegotiationError extends Error {
  readonly kind: ProtocolNegotiationFailureKind
  readonly code?: number
  readonly supported?: number[]

  constructor(kind: ProtocolNegotiationFailureKind, message: string, details: { code?: number; supported?: number[] } = {}) {
    super(message)
    this.name = 'ProtocolNegotiationError'
    this.kind = kind
    this.code = details.code
    this.supported = details.supported
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function supportedVersionsFrom(value: unknown): number[] | undefined {
  const record = isRecord(value) ? value : null
  const supported = record?.supported
  if (!Array.isArray(supported)) return undefined
  const versions = supported.filter((item): item is number => typeof item === 'number' && Number.isInteger(item))
  return versions.length ? versions : undefined
}

/** 只有这两类失败允许回退；其余错误直接失败。 */
export function isFallbackEligible(error: unknown): boolean {
  if (error instanceof ProtocolNegotiationError) {
    return error.kind === 'unsupported-version' || error.kind === 'invalid-initialize-response'
  }
  if (error instanceof JsonRpcError) return error.code === ACP_ERROR_VERSION_MISMATCH
  if (isRecord(error) && error.code === ACP_ERROR_VERSION_MISMATCH) return true
  return false
}

function toNegotiationError(error: unknown): ProtocolNegotiationError {
  if (error instanceof ProtocolNegotiationError) return error
  if (error instanceof JsonRpcError) {
    if (error.code === ACP_ERROR_VERSION_MISMATCH) {
      return new ProtocolNegotiationError('unsupported-version', error.message, { code: error.code, supported: supportedVersionsFrom(error.data) })
    }
    return new ProtocolNegotiationError('fatal', error.message, { code: error.code })
  }
  const record = isRecord(error) ? error : null
  const code = typeof record?.code === 'number' ? record.code : undefined
  const message = typeof record?.message === 'string' ? record.message : error instanceof Error ? error.message : String(error)
  if (code === ACP_ERROR_VERSION_MISMATCH) return new ProtocolNegotiationError('unsupported-version', message, { code, supported: supportedVersionsFrom(record?.data) })
  return new ProtocolNegotiationError('fatal', message, { code })
}

export interface ProtocolNegotiationResult {
  protocolVersion: ProtocolVersionLabel
  raw: unknown
  agentCapabilities: unknown
}

/** 校验 initialize 响应；版本低于请求视为 UnsupportedVersion（v2 LowerVersion）。 */
export function parseInitializeResult(raw: unknown, requestedVersion: number): ProtocolNegotiationResult {
  if (!isRecord(raw)) {
    throw new ProtocolNegotiationError('invalid-initialize-response', 'initialize response is not an object')
  }
  const version = raw.protocolVersion
  if (version !== ACP_PROTOCOL_V1 && version !== ACP_PROTOCOL_V2) {
    throw new ProtocolNegotiationError('invalid-initialize-response', `initialize response has unsupported protocolVersion: ${String(version)}`)
  }
  if (version > requestedVersion) {
    throw new ProtocolNegotiationError('invalid-initialize-response', `Agent negotiated ${version} above requested ${requestedVersion}`)
  }
  if (version < requestedVersion) {
    throw new ProtocolNegotiationError('unsupported-version', `Agent lowered protocol to ${version}`, { supported: [version] })
  }
  return {
    protocolVersion: version === ACP_PROTOCOL_V2 ? 'v2' : 'v1',
    raw,
    agentCapabilities: raw.agentCapabilities,
  }
}

export interface NegotiateInitializeOptions {
  /** 默认 false：只有 Adapter 显式开启才尝试 v2 */
  preferV2?: boolean
  initialize: (protocolVersion: number) => Promise<unknown>
  onFallback?: (error: unknown) => void
}

export async function negotiateInitialize(options: NegotiateInitializeOptions): Promise<ProtocolNegotiationResult> {
  if (options.preferV2) {
    try {
      return parseInitializeResult(await options.initialize(ACP_PROTOCOL_V2), ACP_PROTOCOL_V2)
    } catch (error) {
      if (!isFallbackEligible(error)) throw toNegotiationError(error)
      options.onFallback?.(error)
    }
  }
  try {
    return parseInitializeResult(await options.initialize(ACP_PROTOCOL_V1), ACP_PROTOCOL_V1)
  } catch (error) {
    throw toNegotiationError(error)
  }
}

// ── initialize 交换缓存（进程抢先退出时的错误分类） ──────────

export interface InitializeExchangeRecord {
  protocolVersion: number
  startedAt: number
  endedAt?: number
  response?: unknown
  error?: JsonRpcErrorPayload
}

export type InitializeExitClassification = ProtocolNegotiationFailureKind | 'process-exited-before-initialize'

export function startInitializeExchange(protocolVersion: number, now = Date.now()): InitializeExchangeRecord {
  return { protocolVersion, startedAt: now }
}

export function completeInitializeExchange(record: InitializeExchangeRecord, response: unknown, now = Date.now()): InitializeExchangeRecord {
  record.response = response
  record.endedAt = now
  return record
}

export function failInitializeExchange(record: InitializeExchangeRecord, error: unknown, now = Date.now()): InitializeExchangeRecord {
  const recordError = isRecord(error) ? error : null
  record.error = {
    code: typeof recordError?.code === 'number' ? recordError.code : -32603,
    message: typeof recordError?.message === 'string' ? recordError.message : error instanceof Error ? error.message : String(error),
    data: recordError?.data,
  }
  record.endedAt = now
  return record
}

/**
 * 进程退出抢先于 initialize 完成时，用缓存记录区分「版本不符」与「进程根本没起来」，
 * 不能统一报「进程退出」。
 */
export function classifyInitializeExit(record: InitializeExchangeRecord | undefined): InitializeExitClassification {
  if (!record) return 'process-exited-before-initialize'
  if (record.error) {
    if (record.error.code === ACP_ERROR_VERSION_MISMATCH) return 'unsupported-version'
    return 'fatal'
  }
  if (record.response === undefined) return 'process-exited-before-initialize'
  try {
    parseInitializeResult(record.response, record.protocolVersion)
    return 'fatal'
  } catch (error) {
    return error instanceof ProtocolNegotiationError ? error.kind : 'fatal'
  }
}
