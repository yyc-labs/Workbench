import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { containsLinkSyntax, extractTranscriptRefHref, parseFileLinkLineRef, parseLabelLineSuffix, splitFileLinkTarget, stripPathLineSuffix } = loadTsModule('src/core/shared/markdownFileLinkRef.ts')

test('行号优先级：label 尾部 :行号[:列] 最优', () => {
  assert.deepEqual(parseFileLinkLineRef('src/a/b.py:122', 'src/a/b.py'), { line: 122, column: null })
  assert.deepEqual(parseFileLinkLineRef('src/a/b.py:170:5', 'src/a/b.py'), { line: 170, column: 5 })
})

test('行号优先级：#L 片段次之', () => {
  assert.deepEqual(parseFileLinkLineRef('b.py', 'src/a/b.py#L107'), { line: 107, column: null })
})

test('行号优先级：target 路径尾部 :行号[:列] 兜底', () => {
  assert.deepEqual(parseFileLinkLineRef('load_context', 'src/a/b.py:214'), { line: 214, column: null })
  assert.deepEqual(parseFileLinkLineRef('见这里', 'src/a/b.py:170:5'), { line: 170, column: 5 })
})

test('无任何行号信息返回 null', () => {
  assert.deepEqual(parseFileLinkLineRef('b.py', 'src/a/b.py'), { line: null, column: null })
})

test('splitFileLinkTarget 剥离 query、片段与行号后缀', () => {
  assert.deepEqual(splitFileLinkTarget('src/a/b.py:214?raw=1'), { path: 'src/a/b.py', fragmentLine: null, line: 214, column: null })
  assert.deepEqual(splitFileLinkTarget('src/a/b.py#L107'), { path: 'src/a/b.py', fragmentLine: 107, line: null, column: null })
  assert.deepEqual(stripPathLineSuffix('D:/proj/src/a.ts'), { path: 'D:/proj/src/a.ts', line: null, column: null })
})

test('Windows 盘符与无数字冒号不被误剥', () => {
  assert.deepEqual(stripPathLineSuffix('D:/a/README:notes'), { path: 'D:/a/README:notes', line: null, column: null })
  assert.equal(parseLabelLineSuffix('纯文字 label'), null)
  assert.deepEqual(parseLabelLineSuffix('src/a.ts:12'), { base: 'src/a.ts', line: 12, column: null })
})

test('extractTranscriptRefHref 救援嵌套链接并透传规范 href', () => {
  assert.equal(extractTranscriptRefHref('[src/a.ts:12](transcript-ref://ts-file-x-ref-2)'), 'transcript-ref://ts-file-x-ref-2')
  assert.equal(extractTranscriptRefHref('transcript-ref://ts-file-x-ref-2'), 'transcript-ref://ts-file-x-ref-2')
  assert.equal(extractTranscriptRefHref('src/a.ts:12'), null)
})

test('containsLinkSyntax 识别嵌套链接残留串', () => {
  assert.equal(containsLinkSyntax('[src/a.ts:12](transcript-ref://x'), true)
  assert.equal(containsLinkSyntax('src/a.ts'), false)
})
