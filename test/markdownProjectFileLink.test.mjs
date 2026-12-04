import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from './helpers/load-ts-module.mjs'

const { buildProjectFileRefHref, extractInlineFileLinkTokens, inlineProjectFileLinkTokens, parseProjectFileRefHref } = loadTsModule('src/core/renderer/lib/markdownProjectFileLink.ts')

function target(relativePath, line = null, column = null) {
  return { relativePath, line, column }
}

test('默认模式：裸路径参与识别，行内代码与围栏块不参与', () => {
  const text = ['见 src/app.ts:12 与 `lib/inline.ts`。', '', '```ts', 'import x from "src/fenced.ts"', '```'].join('\n')
  assert.deepEqual(
    extractInlineFileLinkTokens(text).map((item) => item.token),
    ['src/app.ts:12'],
  )

  const resolved = new Map([['src/app.ts:12', target('src/app.ts', 12)]])
  assert.equal(inlineProjectFileLinkTokens(text, resolved), ['见 [src/app.ts:12](transcript-ref://inline/src%2Fapp.ts/12) 与 `lib/inline.ts`。', '', '```ts', 'import x from "src/fenced.ts"', '```'].join('\n'))
})

test('includeInlineCode：整段行内代码是路径时去掉反引号变成引用，其他代码段保持原样', () => {
  const text = '见 `docs/todo/a.md` 与 `npm run dev`，以及 `src/app.ts:12`。'
  const options = { includeInlineCode: true }
  assert.deepEqual(
    extractInlineFileLinkTokens(text, options).map((item) => item.token),
    ['docs/todo/a.md', 'src/app.ts:12'],
  )

  const resolved = new Map([
    ['docs/todo/a.md', target('docs/todo/a.md')],
    ['src/app.ts:12', target('src/app.ts', 12)],
  ])
  assert.equal(inlineProjectFileLinkTokens(text, resolved, options), '见 [docs/todo/a.md](transcript-ref://inline/docs%2Ftodo%2Fa.md/0) 与 `npm run dev`，以及 [src/app.ts:12](transcript-ref://inline/src%2Fapp.ts/12)。')
})

test('includeInlineCode：围栏块与已有 Markdown 链接都不改写', () => {
  const options = { includeInlineCode: true }
  const fenced = ['```md', '`docs/a.md`', '```'].join('\n')
  assert.deepEqual(extractInlineFileLinkTokens(fenced, options), [])
  const resolved = new Map([['docs/a.md', target('docs/a.md')]])
  assert.equal(inlineProjectFileLinkTokens(fenced, resolved, options), fenced)
  assert.equal(inlineProjectFileLinkTokens('[设计稿](docs/a.md)', resolved, options), '[设计稿](docs/a.md)')
})

test('内联引用 href 与项目相对路径可双向解析', () => {
  const href = buildProjectFileRefHref('src/core/renderer/pages/agent/AgentPage.tsx', 24)
  assert.deepEqual(parseProjectFileRefHref(href), { relativePath: 'src/core/renderer/pages/agent/AgentPage.tsx', line: 24 })
  assert.deepEqual(parseProjectFileRefHref(buildProjectFileRefHref('docs/a.md', null)), { relativePath: 'docs/a.md', line: null })
  assert.equal(parseProjectFileRefHref('https://example.com'), null)
})
