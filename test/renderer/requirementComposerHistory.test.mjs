import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { COMPOSER_HISTORY_LIMIT, commitComposerHistory, createComposerHistory, redoComposerHistory, undoComposerHistory } = loadTsModule('src/core/renderer/pages/requirements/requirementComposerHistory.ts')

const snap = (text, caret = text.length) => ({ caret, text })

test('commitComposerHistory 把连续打字并进一步，标识操作单独成步', () => {
  let history = createComposerHistory(snap(''))
  history = commitComposerHistory(history, snap('写'), { kind: 'typing', merge: false })
  assert.deepEqual(
    history.past.map((s) => s.text),
    [''],
  )

  // 同一种改动 + 调用方判定可合并 → 只更新 present，不压栈
  const merged = commitComposerHistory(history, snap('写完'), { kind: 'typing', merge: true })
  assert.deepEqual(
    merged.past.map((s) => s.text),
    [''],
  )
  assert.equal(merged.present.text, '写完')

  // 标识插入单独成步，前一步进栈
  const withToken = commitComposerHistory(merged, snap('写完[src/a.ts](src/a.ts)', 4), { kind: 'token', merge: false })
  assert.deepEqual(
    withToken.past.map((s) => s.text),
    ['', '写完'],
  )
  assert.equal(withToken.mergeable, false, '标识之后紧接着打字要开新步')
})

test('撤销/重做把正文和光标一起搬回来', () => {
  let history = createComposerHistory(snap('a'))
  history = commitComposerHistory(history, snap('ab'), { kind: 'typing', merge: false })
  history = commitComposerHistory(history, snap('ab[src/a.ts](src/a.ts)'), { kind: 'token', merge: false })

  const undone = undoComposerHistory(history)
  assert.equal(undone.present.text, 'ab')
  assert.equal(undone.present.caret, 2)
  assert.deepEqual(undone.future[0], snap('ab[src/a.ts](src/a.ts)'))

  assert.deepEqual(undoComposerHistory(undone).present, snap('a'))
  // 栈空了就把原对象返回，调用方靠引用相等判断「无可撤销」
  const bottom = undoComposerHistory(undoComposerHistory(undone))
  assert.equal(bottom.past.length, 0)
  assert.equal(undoComposerHistory(bottom), bottom)

  assert.equal(redoComposerHistory(bottom).present.text, 'ab')
  assert.equal(redoComposerHistory(bottom).future[0].text, 'ab[src/a.ts](src/a.ts)')
  assert.equal(redoComposerHistory(undone).present.text, 'ab[src/a.ts](src/a.ts)')
  assert.equal(redoComposerHistory(history), history)
})

test('新改动清掉重做分支，重复快照不占栈位', () => {
  let history = createComposerHistory(snap('x'))
  history = commitComposerHistory(history, snap('xy'), { kind: 'typing', merge: false })
  const undone = undoComposerHistory(history)
  assert.equal(undone.future.length, 1)

  const fresh = commitComposerHistory(undone, snap('xz'), { kind: 'typing', merge: false })
  assert.deepEqual(fresh.future, [])
  assert.deepEqual(
    fresh.past.map((s) => s.text),
    ['x'],
  )

  const same = commitComposerHistory(fresh, snap('xz'), { kind: 'typing', merge: false })
  assert.deepEqual(
    same.past.map((s) => s.text),
    ['x'],
    '正文和光标都没变就别记一步',
  )
})

test('撤销栈有界，长文输入也不会无限增长', () => {
  let history = createComposerHistory(snap('0'))
  for (let i = 1; i <= COMPOSER_HISTORY_LIMIT + 20; i += 1) history = commitComposerHistory(history, snap(String(i)), { kind: 'token', merge: false })
  assert.equal(history.past.length, COMPOSER_HISTORY_LIMIT)
  assert.equal(history.past[history.past.length - 1].text, String(COMPOSER_HISTORY_LIMIT + 19))
})
