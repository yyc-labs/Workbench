import { useCallback, useState } from 'react'
import { normalizeReferenceFontSize, type ReferenceFontKind, readReferenceFontSize, saveReferenceFontSize } from '../lib/referenceFontSize'

/** 转录「代码查看」与只读工作区快照共用的字号偏好：写入即持久化，代码与 md 各一份。 */
export function useReferenceFontSize(kind: ReferenceFontKind): [number, (next: number) => void] {
  const [value, setValue] = useState(() => readReferenceFontSize(kind))
  const commit = useCallback(
    (next: number) => {
      const normalized = normalizeReferenceFontSize(kind, next)
      setValue(normalized)
      saveReferenceFontSize(kind, normalized)
    },
    [kind],
  )
  return [value, commit]
}
