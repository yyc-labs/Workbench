import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
    removeItem: (key) => {
      store.delete(key)
    },
    has: (key) => store.has(key),
  }
}

globalThis.window = {
  localStorage: createMemoryStorage(),
}

const { normalizeCodeFileTreeScrollTop, readCodeFileTreeScrollTop, writeCodeFileTreeScrollTop } = loadTsModule('src/core/renderer/pages/code/code.fileTreeScrollMemory.ts')

test('normalizeCodeFileTreeScrollTop：非法/非正数归一为 null，小数取整', () => {
  assert.equal(normalizeCodeFileTreeScrollTop(undefined), null)
  assert.equal(normalizeCodeFileTreeScrollTop(null), null)
  assert.equal(normalizeCodeFileTreeScrollTop('abc'), null)
  assert.equal(normalizeCodeFileTreeScrollTop(Number.NaN), null)
  assert.equal(normalizeCodeFileTreeScrollTop(Number.POSITIVE_INFINITY), null)
  assert.equal(normalizeCodeFileTreeScrollTop(0), null)
  assert.equal(normalizeCodeFileTreeScrollTop(-12), null)
  assert.equal(normalizeCodeFileTreeScrollTop(37.6), 38)
  // 字符串形态（localStorage 读出来的值）
  assert.equal(normalizeCodeFileTreeScrollTop('245'), 245)
})

test('normalizeCodeFileTreeScrollTop：超大数据钳制在上限内', () => {
  assert.equal(normalizeCodeFileTreeScrollTop(50_000_000), 10_000_000)
})

test('write/read 往返：按项目路径隔离', () => {
  writeCodeFileTreeScrollTop('D:/repos/app-a', 1234)
  writeCodeFileTreeScrollTop('D:/repos/app-b', 88)

  assert.equal(readCodeFileTreeScrollTop('D:/repos/app-a'), 1234)
  assert.equal(readCodeFileTreeScrollTop('D:/repos/app-b'), 88)
  assert.equal(readCodeFileTreeScrollTop('D:/repos/app-c'), null)
})

test('writeCodeFileTreeScrollTop：0 / 负数清除记忆', () => {
  writeCodeFileTreeScrollTop('D:/repos/app-a', 500)
  assert.equal(readCodeFileTreeScrollTop('D:/repos/app-a'), 500)

  writeCodeFileTreeScrollTop('D:/repos/app-a', 0)
  assert.equal(readCodeFileTreeScrollTop('D:/repos/app-a'), null)

  writeCodeFileTreeScrollTop('D:/repos/app-a', 300)
  writeCodeFileTreeScrollTop('D:/repos/app-a', -1)
  assert.equal(readCodeFileTreeScrollTop('D:/repos/app-a'), null)
})

test('空路径不读写；存储异常时静默降级', () => {
  writeCodeFileTreeScrollTop('', 100)
  assert.equal(readCodeFileTreeScrollTop(''), null)
  assert.equal(readCodeFileTreeScrollTop(undefined), null)

  const previousWindow = globalThis.window
  globalThis.window = {
    localStorage: {
      getItem: () => {
        throw new Error('quota')
      },
      setItem: () => {
        throw new Error('quota')
      },
      removeItem: () => {
        throw new Error('quota')
      },
    },
  }
  try {
    assert.equal(readCodeFileTreeScrollTop('D:/repos/app-a'), null)
    assert.doesNotThrow(() => writeCodeFileTreeScrollTop('D:/repos/app-a', 99))
  } finally {
    globalThis.window = previousWindow
  }
})
