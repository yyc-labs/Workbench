import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { recolorIdentifierTokens, shouldRecolorIdentifiers } = loadTsModule('src/core/renderer/lib/textmate/textmate.identifierRecolor.ts')

// token 元数据：bit15 起 9 位是前景色下标；bit13 起是字体样式。
const FONT_STYLE_BIT = 1 << 13
const meta = (colorIndex, fontStyle = 0) => ((fontStyle << 13) | (colorIndex << 15)) >>> 0

function toSpans(line, tokens) {
  const spans = []
  for (let i = 0; i < tokens.length; i += 2) {
    const start = tokens[i]
    const end = i + 2 < tokens.length ? tokens[i + 2] : line.length
    spans.push({ text: line.slice(start, end), color: (tokens[i + 1] >>> 15) & 0x1ff, raw: tokens[i + 1] })
  }
  return spans
}

test('默认前景色里的标识符会拆成独立 token 并换成变量色', () => {
  const line = 'foo = bar'
  const tokens = Uint32Array.from([0, meta(1)])
  const result = recolorIdentifierTokens(line, tokens, 7, new Set([1]))
  const spans = toSpans(line, result)
  assert.deepEqual(
    spans.map((span) => [span.text, span.color]),
    [
      ['foo', 7],
      [' = ', 1],
      ['bar', 7],
    ],
  )
})

test('非默认色的 token 原样保留，字体样式位不受影响', () => {
  const line = 'def f'
  const tokens = Uint32Array.from([0, meta(4, 1), 3, meta(1, 1)])
  const result = recolorIdentifierTokens(line, tokens, 7, new Set([1]))
  const spans = toSpans(line, result)
  assert.deepEqual(
    spans.map((span) => [span.text, span.color]),
    [
      ['def', 4],
      [' ', 1],
      ['f', 7],
    ],
  )
  // 原 token 的字体样式位整体保留
  assert.equal(spans[0].raw, meta(4, 1))
  assert.equal(spans[2].raw, meta(7, 1))
})

test('没有变量色下标时不做任何改写', () => {
  const line = 'foo'
  const tokens = Uint32Array.from([0, meta(1)])
  assert.equal(recolorIdentifierTokens(line, tokens, -1, new Set([1])), tokens)
  assert.equal(recolorIdentifierTokens(line, tokens, 7, new Set()), tokens)
})

test('正文/配置语言不参与标识符补色', () => {
  assert.equal(shouldRecolorIdentifiers('python'), true)
  assert.equal(shouldRecolorIdentifiers('typescript'), true)
  assert.equal(shouldRecolorIdentifiers('go'), true)
  assert.equal(shouldRecolorIdentifiers('markdown'), false)
  assert.equal(shouldRecolorIdentifiers('html'), false)
  assert.equal(shouldRecolorIdentifiers('yaml'), false)
  assert.equal(shouldRecolorIdentifiers('css'), false)
})
