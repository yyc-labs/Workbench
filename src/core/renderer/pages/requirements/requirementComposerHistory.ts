/** 一次可撤销的输入框状态：正文 + 光标（撤销后选区按同一位置塌陷即可，不必还原高亮范围）。 */
export type ComposerSnapshot = { caret: number; text: string }

export type ComposerCommitKind = 'token' | 'typing'

export type ComposerHistory = {
  /** 当前这一步是否还能被下一次打字并进去（连续输入算一步，Ctrl+Z 一次退一段）。 */
  mergeable: boolean
  past: ComposerSnapshot[]
  present: ComposerSnapshot
  future: ComposerSnapshot[]
}

/** 撤销栈有界，长文输入也不会把内存吃出问题。 */
export const COMPOSER_HISTORY_LIMIT = 80

export function createComposerHistory(snapshot: ComposerSnapshot = { caret: 0, text: '' }): ComposerHistory {
  return { mergeable: false, past: [], present: snapshot, future: [] }
}

/**
 * 记一步。`merge` 由调用方判断（同一种改动 + 停手时间够短），为真就并进当前步；
 * 标识插入/删除/搬移用 `kind: 'token'` 单独成步，并且之后的打字必须开新步。
 */
export function commitComposerHistory(history: ComposerHistory, next: ComposerSnapshot, options: { kind: ComposerCommitKind; merge: boolean }): ComposerHistory {
  if (options.merge && history.mergeable) return { ...history, present: next }
  const unchanged = history.present.text === next.text && history.present.caret === next.caret
  const past = unchanged ? history.past : [...history.past, history.present].slice(-COMPOSER_HISTORY_LIMIT)
  return { future: [], mergeable: options.kind === 'typing', past, present: next }
}

export function undoComposerHistory(history: ComposerHistory): ComposerHistory {
  const previous = history.past[history.past.length - 1]
  if (!previous) return history
  return { future: [history.present, ...history.future], mergeable: false, past: history.past.slice(0, -1), present: previous }
}

export function redoComposerHistory(history: ComposerHistory): ComposerHistory {
  const next = history.future[0]
  if (!next) return history
  return { future: history.future.slice(1), mergeable: false, past: [...history.past, history.present].slice(-COMPOSER_HISTORY_LIMIT), present: next }
}
