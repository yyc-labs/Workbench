import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildProjectFileRefDisplayLabel, buildProjectFileRefHref, extractInlineFileLinkTokens, inlineProjectFileLinkTokens, localAbsolutePathFromFileUrl, parseFileRefTextToken, parseMarkdownLinkRefLine, parseProjectFileRefHref } = loadTsModule('src/core/renderer/lib/markdownProjectFileLink.ts')

test('行号优先级：label 尾部 :行号 最优', () => {
  assert.deepEqual(parseMarkdownLinkRefLine('src/core/shared/rules.ts:107', 'src/core/shared/rules.ts'), { line: 107, column: null })
})

test('行号优先级：#L 片段兜底', () => {
  assert.deepEqual(parseMarkdownLinkRefLine('rules.ts', 'src/core/shared/rules.ts#L107'), { line: 107, column: null })
})

test('无行号信息返回 null', () => {
  assert.deepEqual(parseMarkdownLinkRefLine('rules.ts', 'src/core/shared/rules.ts'), { line: null, column: null })
  assert.deepEqual(parseMarkdownLinkRefLine('README', 'docs/guide.md'), { line: null, column: null })
})

test('label 支持 行号:列号', () => {
  assert.deepEqual(parseMarkdownLinkRefLine('orchestrator.py:170:5', 'code/orchestrator.py'), { line: 170, column: 5 })
})

test('行号优先级：href 路径尾部 :行号[:列] 兜底', () => {
  assert.deepEqual(parseMarkdownLinkRefLine('orchestrator.py', 'code/apps/api/runs/orchestrator.py:122'), { line: 122, column: null })
  assert.deepEqual(parseMarkdownLinkRefLine('orchestrator.py:122', 'code/apps/api/runs/orchestrator.py:122'), { line: 122, column: null })
  assert.deepEqual(parseMarkdownLinkRefLine('见这里', 'code/orchestrator.py:170:5'), { line: 170, column: 5 })
})

test('纯 Windows 盘符开头路径不被误判为带行号', () => {
  assert.deepEqual(parseMarkdownLinkRefLine('D:\\proj\\src\\a.ts', 'D:\\proj\\src\\a.ts'), { line: null, column: null })
})

test('提取句中含行号的文件 token', () => {
  const tokens = extractInlineFileLinkTokens('见 src/a/b.ts:12 的实现，另有 D:\\proj\\src\\c.ts:3:9 参考')
  assert.deepEqual(tokens, [
    { token: 'src/a/b.ts:12', path: 'src/a/b.ts', line: 12, column: null },
    { token: 'D:\\proj\\src\\c.ts:3:9', path: 'D:\\proj\\src\\c.ts', line: 3, column: 9 },
  ])
})

test('跳过围栏/行内代码与 URL', () => {
  assert.deepEqual(extractInlineFileLinkTokens('访问 https://example.com/a.png'), [])
  assert.deepEqual(extractInlineFileLinkTokens('运行 `npm run build` 后看：\n```\nsrc/hidden/inside.ts\n```'), [])
})

test('无扩展名或纯目录不识别', () => {
  assert.deepEqual(extractInlineFileLinkTokens('在 src/components 目录下'), [])
})

test('已验证 token 转为内联引用链接，未验证保持原样', () => {
  const resolved = new Map([['src/a/b.ts:12', { relativePath: 'src/a/b.ts', line: 12, column: null }]])
  const inlined = inlineProjectFileLinkTokens('见 src/a/b.ts:12 与 src/missing.ts:9', resolved)
  assert.equal(inlined, '见 [src/a/b.ts:12](transcript-ref://inline/src%2Fa%2Fb.ts/12) 与 src/missing.ts:9')
})

test('已有 Markdown 链接（含 transcript-ref 整行引用）保持原样', () => {
  const resolved = new Map([['src/a/b.ts:12', { relativePath: 'src/a/b.ts', line: 12, column: null }]])
  const source = '详见 [src/a/b.ts:12](transcript-ref://ref-3) 与 [其它](src/a/b.ts:12)'
  assert.equal(inlineProjectFileLinkTokens(source, resolved), source)
})

test('内联引用 href 编码与解析成对', () => {
  const href = buildProjectFileRefHref('src/a b/c.ts', 42)
  assert.deepEqual(parseProjectFileRefHref(href), { relativePath: 'src/a b/c.ts', line: 42 })
  assert.deepEqual(parseProjectFileRefHref(buildProjectFileRefHref('src/a.ts', null)), { relativePath: 'src/a.ts', line: null })
  assert.equal(parseProjectFileRefHref('transcript-ref://ref-1'), null)
})

test('file:// URL 还原本地绝对路径', () => {
  assert.equal(localAbsolutePathFromFileUrl('file:///D:/proj/src/a.ts'), 'D:/proj/src/a.ts')
  assert.equal(localAbsolutePathFromFileUrl('src/a.ts'), null)
})

test('整段路径 token 解析：行列后缀与 Windows 盘符', () => {
  assert.deepEqual(parseFileRefTextToken('src/a/b.ts:12'), { token: 'src/a/b.ts:12', path: 'src/a/b.ts', line: 12, column: null })
  assert.deepEqual(parseFileRefTextToken('src/a/b.ts:12:5'), { token: 'src/a/b.ts:12:5', path: 'src/a/b.ts', line: 12, column: 5 })
  assert.deepEqual(parseFileRefTextToken('D:\\proj\\src\\c.ts:3'), { token: 'D:\\proj\\src\\c.ts:3', path: 'D:\\proj\\src\\c.ts', line: 3, column: null })
  assert.equal(parseFileRefTextToken('见 src/a/b.ts:12 的实现'), null)
  assert.equal(parseFileRefTextToken('src/components'), null)
})

test('胶囊展示文本只留文件名:行号', () => {
  assert.equal(buildProjectFileRefDisplayLabel('zzh/ai4s-frontend/src/pages/Build/ToolBox/index.tsx', 171, null), 'index.tsx:171')
  assert.equal(buildProjectFileRefDisplayLabel('laga_agent/src/factory.py', 131, 7), 'factory.py:131:7')
  assert.equal(buildProjectFileRefDisplayLabel('docs/README.md', null, null), 'README.md')
  assert.equal(buildProjectFileRefDisplayLabel('D:\\proj\\src\\c.ts', 3, null), 'c.ts:3')
})
