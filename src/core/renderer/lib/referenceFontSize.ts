/**
 * 转录「代码查看」面板的字号偏好：代码（Monaco 源码）与 md 预览各一份，
 * 只作用于该面板，持久化到 localStorage，所有转录共用同一份。
 */
export type ReferenceFontKind = 'code' | 'md'

type ReferenceFontSizeSpec = {
  storageKey: string
  min: number
  max: number
  defaultValue: number
  step: number
}

const SPECS: Record<ReferenceFontKind, ReferenceFontSizeSpec> = {
  code: { storageKey: 'workbench.transcriptReference.codeFontSize', min: 10, max: 24, defaultValue: 13, step: 1 },
  md: { storageKey: 'workbench.transcriptReference.mdFontSize', min: 12, max: 32, defaultValue: 14, step: 1 },
}

export function referenceFontSizeSpec(kind: ReferenceFontKind): ReferenceFontSizeSpec {
  return SPECS[kind]
}

/** 取整并钳制到该类型的合法区间；非法值回落到默认字号。 */
export function normalizeReferenceFontSize(kind: ReferenceFontKind, value: number): number {
  const spec = SPECS[kind]
  if (!Number.isFinite(value)) return spec.defaultValue
  return Math.min(spec.max, Math.max(spec.min, Math.round(value)))
}

/** 按步长增减并钳制；direction 只用 +1 / -1。 */
export function stepReferenceFontSize(kind: ReferenceFontKind, value: number, direction: 1 | -1): number {
  return normalizeReferenceFontSize(kind, value + direction * SPECS[kind].step)
}

export function readReferenceFontSize(kind: ReferenceFontKind): number {
  const spec = SPECS[kind]
  try {
    if (typeof window === 'undefined') return spec.defaultValue
    const raw = window.localStorage.getItem(spec.storageKey)
    if (raw === null) return spec.defaultValue
    return normalizeReferenceFontSize(kind, Number.parseInt(raw, 10))
  } catch {
    return spec.defaultValue
  }
}

/** 等于默认字号时清除记录，保持 localStorage 干净。 */
export function saveReferenceFontSize(kind: ReferenceFontKind, value: number): void {
  const spec = SPECS[kind]
  try {
    const normalized = normalizeReferenceFontSize(kind, value)
    if (normalized === spec.defaultValue) {
      window.localStorage.removeItem(spec.storageKey)
      return
    }
    window.localStorage.setItem(spec.storageKey, String(normalized))
  } catch {
    // localStorage 不可用时静默忽略，仅当前会话内生效。
  }
}
