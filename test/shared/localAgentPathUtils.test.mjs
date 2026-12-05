import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import path from 'node:path'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { countTextLines, detectTextEol, isAgentSelfPath, normalizeAgentRelativePath, normalizeTextEol, resolveProjectCwd, sha256Bytes, toLfText, toLfTextWithIndexMap } = loadTsModule('src/core/electron/main/local-agent/path-utils.ts')

test('missing path reports path is required instead of a type error', () => {
  assert.throws(
    () => normalizeAgentRelativePath(undefined),
    (error) => error.code === 'INVALID_ARGS' && error.message === 'path is required' && error.data?.missing?.[0] === 'path',
  )
  assert.throws(
    () => normalizeAgentRelativePath({}),
    (error) => error.code === 'INVALID_ARGS' && error.message === 'path must be a string',
  )
})

test('detectTextEol follows the dominant line ending', () => {
  assert.equal(detectTextEol('a\nb\n'), '\n')
  assert.equal(detectTextEol('a\r\nb\r\n'), '\r\n')
  assert.equal(detectTextEol('no newline'), '\n')
  assert.equal(detectTextEol(''), '\n')
  // CRLF 与 LF 打平时按 CRLF：宁可保持 Windows 老文件的原样，也不把整篇翻成 LF。
  assert.equal(detectTextEol('a\r\nb\n'), '\r\n')
  assert.equal(detectTextEol('a\nb\nc\r\n'), '\n')
})

test('normalizeTextEol rewrites CRLF, LF and lone CR to the target style', () => {
  assert.equal(normalizeTextEol('a\r\nb', '\n'), 'a\nb')
  assert.equal(normalizeTextEol('a\nb', '\r\n'), 'a\r\nb')
  assert.equal(normalizeTextEol('a\rb', '\r\n'), 'a\r\nb')
  assert.equal(normalizeTextEol('a\r\nb\r\nc', '\r\n'), 'a\r\nb\r\nc')
})

test('toLfText flattens both CRLF and lone CR', () => {
  assert.equal(toLfText('a\r\nb\rc\nd'), 'a\nb\nc\nd')
})

test('toLfTextWithIndexMap maps every LF character back to the original string', () => {
  const source = 'a\r\nb'
  const mapped = toLfTextWithIndexMap(source)
  assert.equal(mapped.text, 'a\nb')
  assert.deepEqual(mapped.indexOf, [0, 2, 3])
  // 用映射切回原文：命中 'a\n' 对应原始切片 'a\r\n'，不会留下悬空的 CR。
  assert.equal(source.slice(mapped.indexOf[0], mapped.indexOf[1] + 1), 'a\r\n')
  assert.equal(source.slice(mapped.indexOf[2], mapped.indexOf[2] + 1), 'b')
})

test('countTextLines does not count the trailing newline as an extra line', () => {
  assert.equal(countTextLines(''), 0)
  assert.equal(countTextLines('\n'), 1)
  assert.equal(countTextLines('a'), 1)
  assert.equal(countTextLines('a\n'), 1)
  assert.equal(countTextLines('a\nb'), 2)
  assert.equal(countTextLines('a\nb\n'), 2)
  assert.equal(countTextLines('a\n\n'), 2)
})

test('isAgentSelfPath recognises every self-referencing spelling', () => {
  // 三个工具曾经各写一版，各自都漏了不同写法：统一后这组用例就是唯一口径。
  for (const value of ['.', './', './.', '././', './/', '.\\.', '.\\']) {
    assert.equal(isAgentSelfPath(value), true, `${JSON.stringify(value)} should be a self path`)
  }
  for (const value of ['', '   ', 'src', 'src/.', '...', '..', '../x', '.git']) {
    assert.equal(isAgentSelfPath(value), false, `${JSON.stringify(value)} should not be a self path`)
  }
  // 绝对路径走独立分支，不算「指向自己」：`C:\\` 和 UNC 都一样。
  assert.equal(isAgentSelfPath(resolveFromRepo('src')), false)
})

test('resolveProjectCwd maps every self-referencing cwd to the project root', () => {
  const projectPath = resolveFromRepo('.')
  for (const value of ['.', './', './.', './/']) {
    assert.deepEqual(resolveProjectCwd(projectPath, value), { absolute: projectPath, relative: '' })
  }
  assert.deepEqual(resolveProjectCwd(projectPath, 'src'), { absolute: path.join(projectPath, 'src'), relative: 'src' })
  // 越界仍然拒绝，统一判定不能把 `..` 一起放行。
  assert.throws(
    () => resolveProjectCwd(projectPath, '..'),
    (error) => error.code === 'PATH_INVALID',
  )
})

test('sha256Bytes hashes the raw bytes instead of re-encoded text', () => {
  const gbk = Buffer.from([0x68, 0x69, 0x20, 0xd6, 0xd0])
  assert.equal(sha256Bytes(gbk), createHash('sha256').update(gbk).digest('hex'))
  // BOM 参与哈希：这正是"磁盘字节"与"去掉 BOM 的文本"两套口径的分界。
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi\n', 'utf8')])
  assert.equal(sha256Bytes(bom), createHash('sha256').update(bom).digest('hex'))
  assert.notEqual(sha256Bytes(bom), sha256Bytes(Buffer.from('hi\n', 'utf8')))
})
