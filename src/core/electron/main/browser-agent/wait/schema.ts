import {
  QUIET_DEFAULT_MS,
  RESPONSE_LOOKBACK_DEFAULT_MS,
  RESPONSE_LOOKBACK_MAX_MS,
  START_ACTIVITY_DEFAULT_MS,
  START_ACTIVITY_MAX_MS,
  START_ACTIVITY_MIN_MS,
  TEXT_STABLE_DEFAULT_MS,
  WAIT_DEFAULT_TIMEOUT_MS,
  WAIT_MAX_CONDITIONS,
  WAIT_MAX_TIMEOUT_MS,
  WAIT_MIN_TIMEOUT_MS,
  WAIT_VALUE_MAX_MS,
  WAIT_VALUE_MIN_MS,
} from './constants'
import { isValidGlob } from './glob'
import type { BrowserWaitInput, WaitCondition, WaitElementState, WaitTarget } from './types'

export type WaitInputResult = { ok: true; input: BrowserWaitInput } | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readString(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === 'string' ? (record[key] as string).trim() : ''
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(num)))
}

function failure(message: string): { ok: false; error: string } {
  return { ok: false, error: message }
}

export function normalizeWaitTarget(value: unknown): WaitTarget | null {
  if (!isRecord(value)) return null
  const target: WaitTarget = {}
  for (const key of ['ref', 'selector', 'xpath', 'role', 'name', 'label', 'placeholder', 'text'] as const) {
    const field = value[key]
    if (typeof field === 'string' && field.trim()) target[key] = field.trim()
  }
  if (typeof value.exact === 'boolean') target.exact = value.exact
  if (Array.isArray(value.frame)) {
    const frame = value.frame
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .slice(0, 4)
      .map((item) => {
        const entry: { selector?: string; name?: string; url?: string } = {}
        for (const key of ['selector', 'name', 'url'] as const) {
          const field = item[key]
          if (typeof field === 'string' && field.trim()) entry[key] = field.trim()
        }
        return entry
      })
      .filter((item) => item.selector || item.name || item.url)
    if (frame.length > 0) target.frame = frame
  }
  if (Object.keys(target).length === 0) return null
  return target
}

const ELEMENT_STATES = new Set<WaitElementState>(['attached', 'detached', 'visible', 'hidden', 'enabled', 'disabled'])
const TEXT_MATCHES = new Set(['contains', 'notContains', 'equals'])
const URL_MATCHES = new Set(['changed', 'contains', 'equals', 'glob'])
const LOAD_STATES = new Set(['load', 'domcontentloaded', 'networkidle'])

export function normalizeWaitCondition(value: unknown, timeoutMs = WAIT_DEFAULT_TIMEOUT_MS): { ok: true; condition: WaitCondition } | { ok: false; error: string } {
  if (!isRecord(value)) return failure('condition must be an object')
  const type = readString(value, 'type')
  switch (type) {
    case 'element': {
      const target = normalizeWaitTarget(value.target)
      if (!target) return failure('element condition needs a target')
      const state = readString(value, 'state') as WaitElementState
      if (!ELEMENT_STATES.has(state)) return failure('element state must be attached/detached/visible/hidden/enabled/disabled')
      return { ok: true, condition: { type: 'element', target, state } }
    }
    case 'text': {
      const match = readString(value, 'match') as 'contains' | 'notContains' | 'equals'
      if (!TEXT_MATCHES.has(match)) return failure('text.match must be contains/notContains/equals')
      const text = typeof value.value === 'string' ? value.value : ''
      if (!text) return failure('text condition needs a non-empty value')
      const target = normalizeWaitTarget(value.target)
      return { ok: true, condition: { type: 'text', match, value: text, ...(target ? { target } : {}) } }
    }
    case 'textLength': {
      const greaterThan = Number.isFinite(Number(value.greaterThan)) ? Math.max(0, Math.trunc(Number(value.greaterThan))) : undefined
      const lessThan = Number.isFinite(Number(value.lessThan)) ? Math.max(0, Math.trunc(Number(value.lessThan))) : undefined
      if (greaterThan === undefined && lessThan === undefined) return failure('textLength needs greaterThan and/or lessThan')
      const target = normalizeWaitTarget(value.target)
      return { ok: true, condition: { type: 'textLength', ...(target ? { target } : {}), ...(greaterThan !== undefined ? { greaterThan } : {}), ...(lessThan !== undefined ? { lessThan } : {}) } }
    }
    case 'textStable': {
      const target = normalizeWaitTarget(value.target)
      const stableMs = clampInt(value.stableMs, TEXT_STABLE_DEFAULT_MS, WAIT_VALUE_MIN_MS, WAIT_VALUE_MAX_MS)
      const startTimeoutMs = Math.min(clampInt(value.startTimeoutMs, START_ACTIVITY_DEFAULT_MS, START_ACTIVITY_MIN_MS, START_ACTIVITY_MAX_MS), timeoutMs)
      return { ok: true, condition: { type: 'textStable', ...(target ? { target } : {}), stableMs, requireActivity: value.requireActivity === true, startTimeoutMs } }
    }
    case 'domQuiet': {
      const target = normalizeWaitTarget(value.target)
      const quietMs = clampInt(value.quietMs, QUIET_DEFAULT_MS, WAIT_VALUE_MIN_MS, WAIT_VALUE_MAX_MS)
      return { ok: true, condition: { type: 'domQuiet', ...(target ? { target } : {}), quietMs } }
    }
    case 'networkQuiet': {
      const quietMs = clampInt(value.quietMs, QUIET_DEFAULT_MS, WAIT_VALUE_MIN_MS, WAIT_VALUE_MAX_MS)
      const includeTypes = Array.isArray(value.includeTypes)
        ? (value.includeTypes.filter((item): item is 'document' | 'xhr' | 'fetch' | 'script' | 'image' => item === 'document' || item === 'xhr' || item === 'fetch' || item === 'script' || item === 'image') as Array<'document' | 'xhr' | 'fetch' | 'script' | 'image'>)
        : undefined
      return { ok: true, condition: { type: 'networkQuiet', quietMs, ...(includeTypes && includeTypes.length > 0 ? { includeTypes } : {}) } }
    }
    case 'websocketQuiet': {
      const quietMs = clampInt(value.quietMs, QUIET_DEFAULT_MS, WAIT_VALUE_MIN_MS, WAIT_VALUE_MAX_MS)
      return { ok: true, condition: { type: 'websocketQuiet', quietMs } }
    }
    case 'url': {
      const match = readString(value, 'match') as 'changed' | 'contains' | 'equals' | 'glob'
      if (!URL_MATCHES.has(match)) return failure('url.match must be changed/contains/equals/glob')
      const urlValue = typeof value.value === 'string' ? value.value : ''
      if (match !== 'changed' && !urlValue) return failure('url condition needs a value')
      if (match === 'glob' && !isValidGlob(urlValue)) return failure('url.value is not a valid glob')
      return { ok: true, condition: { type: 'url', match, ...(urlValue ? { value: urlValue } : {}) } }
    }
    case 'loadState': {
      const state = readString(value, 'state') as 'load' | 'domcontentloaded' | 'networkidle'
      if (!LOAD_STATES.has(state)) return failure('loadState.state must be load/domcontentloaded/networkidle')
      return { ok: true, condition: { type: 'loadState', state } }
    }
    case 'response': {
      const url = readString(value, 'url')
      if (url && !isValidGlob(url)) return failure('response.url is not a valid glob')
      const method = readString(value, 'method')
      const statusRecord = isRecord(value.status) ? value.status : null
      const status = statusRecord
        ? {
            ...(Number.isFinite(Number(statusRecord.min)) ? { min: clampInt(statusRecord.min, 100, 100, 599) } : {}),
            ...(Number.isFinite(Number(statusRecord.max)) ? { max: clampInt(statusRecord.max, 599, 100, 599) } : {}),
          }
        : undefined
      const lookbackMs = Math.min(clampInt(value.lookbackMs, RESPONSE_LOOKBACK_DEFAULT_MS, 0, RESPONSE_LOOKBACK_MAX_MS), RESPONSE_LOOKBACK_MAX_MS)
      return {
        ok: true,
        condition: {
          type: 'response',
          ...(url ? { url } : {}),
          ...(method ? { method } : {}),
          ...(status && (status.min !== undefined || status.max !== undefined) ? { status } : {}),
          lookbackMs,
        },
      }
    }
    case 'download': {
      const filenamePattern = readString(value, 'filenamePattern')
      if (filenamePattern && !isValidGlob(filenamePattern)) return failure('download.filenamePattern is not a valid glob')
      return { ok: true, condition: { type: 'download', ...(filenamePattern ? { filenamePattern } : {}) } }
    }
    case 'popup': {
      const urlPattern = readString(value, 'urlPattern')
      if (urlPattern && !isValidGlob(urlPattern)) return failure('popup.urlPattern is not a valid glob')
      return { ok: true, condition: { type: 'popup', ...(urlPattern ? { urlPattern } : {}) } }
    }
    default:
      return failure(`unsupported condition type: ${type || '(missing)'}`)
  }
}

/**
 * 入参归一化：新 schema 只增不改；旧会话的 text / ref / loadState 映射为单条件。
 * ref 需要 snapshotId（由调用方先做快照身份校验）。
 */
export function normalizeWaitInput(args: Record<string, unknown>): WaitInputResult {
  const timeoutMs = clampInt(args.timeoutMs, WAIT_DEFAULT_TIMEOUT_MS, WAIT_MIN_TIMEOUT_MS, WAIT_MAX_TIMEOUT_MS)
  const match = args.match === 'any' ? 'any' : 'all'
  const includeTail = args.includeTail !== false
  const snapshotId = readString(args, 'snapshotId') || undefined
  const actionId = readString(args, 'actionId') || undefined
  const tabId = readString(args, 'tabId') || undefined

  let conditions: WaitCondition[] = []
  if (Array.isArray(args.conditions)) {
    if (args.conditions.length === 0) return failure('conditions must not be empty')
    if (args.conditions.length > WAIT_MAX_CONDITIONS) return failure(`at most ${WAIT_MAX_CONDITIONS} conditions are allowed`)
    for (const raw of args.conditions) {
      const normalized = normalizeWaitCondition(raw, timeoutMs)
      if (!normalized.ok) return normalized
      conditions.push(normalized.condition)
    }
  } else {
    // 旧参数兼容：text / ref / loadState。
    const text = readString(args, 'text')
    const ref = readString(args, 'ref')
    const loadState = readString(args, 'loadState')
    if (text) conditions.push({ type: 'text', match: 'contains', value: text })
    if (ref) {
      if (!snapshotId) return failure('Using a ref requires snapshotId from browser_snapshot.')
      conditions.push({ type: 'element', target: { ref }, state: 'visible' })
    }
    if (loadState === 'load' || loadState === 'domcontentloaded' || loadState === 'networkidle') {
      conditions.push({ type: 'loadState', state: loadState })
    }
    conditions = conditions.slice(0, WAIT_MAX_CONDITIONS)
  }
  if (conditions.length === 0) return failure('Provide conditions, or legacy text / ref / loadState.')

  return {
    ok: true,
    input: {
      conditions,
      match,
      timeoutMs,
      includeTail,
      ...(snapshotId ? { snapshotId } : {}),
      ...(actionId ? { actionId } : {}),
      ...(tabId ? { tabId } : {}),
    },
  }
}
