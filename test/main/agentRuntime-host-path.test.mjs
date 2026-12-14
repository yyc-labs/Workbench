import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { canonicalPath, isLexicallyContained, isAbsolutePath, resolveContainedPath } = loadTsModule('src/core/electron/main/agent-runtime/host/path-security.ts')

test('canonicalPath: 分隔符、.. 与 Windows 前缀规范化', () => {
  assert.equal(canonicalPath('C:\\proj\\..\\evil'), 'C:/evil')
  assert.equal(canonicalPath('\\\\?\\C:\\proj\\a'), 'C:/proj/a')
  assert.equal(canonicalPath('C:/proj/./a/'), 'C:/proj/a')
  assert.equal(canonicalPath('//wsl.localhost/Ubuntu/home/x'), '//wsl.localhost/Ubuntu/home/x')
  assert.equal(canonicalPath('relative/path'), 'relative/path')
  assert.throws(() => canonicalPath('C:/a\u0000b'))
})

test('isLexicallyContained: 前缀目录不误判，大小写可切换', () => {
  assert.equal(isLexicallyContained('C:/proj', 'C:/proj/a.ts'), true)
  assert.equal(isLexicallyContained('C:/proj', 'C:/proj'), true)
  assert.equal(isLexicallyContained('C:/proj', 'C:/proj2/a.ts'), false)
  assert.equal(isLexicallyContained('C:/proj', 'C:/proj/../evil'), false)
  assert.equal(isLexicallyContained('C:/Proj', 'c:/proj/a.ts', true), true)
  assert.equal(isLexicallyContained('C:/Proj', 'c:/proj/a.ts', false), false)
})

test('isAbsolutePath', () => {
  assert.equal(isAbsolutePath('C:/a'), true)
  assert.equal(isAbsolutePath('/home/a'), true)
  assert.equal(isAbsolutePath('\\\\server\\share'), true)
  assert.equal(isAbsolutePath('a/b'), false)
})

test('resolveContainedPath: realpath 解析符号链接后仍做 containment', async () => {
  const realpath = async (path) => {
    if (path === 'C:/proj') return 'C:/proj'
    if (path === 'C:/proj/link') return 'C:/outside/secret'
    if (path === 'C:/proj/a.ts') return 'C:/proj/a.ts'
    throw new Error('ENOENT')
  }
  assert.equal((await resolveContainedPath({ candidate: 'C:/proj/a.ts', roots: ['C:/proj'], realpath })).ok, true)
  const escaped = await resolveContainedPath({ candidate: 'C:/proj/link', roots: ['C:/proj'], realpath })
  assert.equal(escaped.ok, false)
  assert.equal(escaped.reason, 'outside')
})

test('resolveContainedPath: 写目标缺失时校验真实父目录', async () => {
  const realpath = async (path) => {
    if (path === 'C:/proj') return 'C:/proj'
    if (path === 'C:/proj/new.txt') throw new Error('ENOENT')
    if (path === 'C:/outside/new.txt') throw new Error('ENOENT')
    if (path === 'C:/outside') return 'C:/outside'
    throw new Error('ENOENT')
  }
  const inside = await resolveContainedPath({ candidate: 'C:/proj/new.txt', roots: ['C:/proj'], realpath, allowMissing: true })
  assert.equal(inside.ok, true)
  assert.equal(inside.path, 'C:/proj/new.txt')

  const outside = await resolveContainedPath({ candidate: 'C:/outside/new.txt', roots: ['C:/proj'], realpath, allowMissing: true })
  assert.equal(outside.ok, false)
  assert.equal(outside.reason, 'outside')
})

test('resolveContainedPath: 相对路径与不存在的根被拒绝', async () => {
  const realpath = async () => {
    throw new Error('ENOENT')
  }
  assert.equal((await resolveContainedPath({ candidate: 'a.ts', roots: ['C:/proj'], realpath })).reason, 'invalid')
  assert.equal((await resolveContainedPath({ candidate: 'C:/proj/a.ts', roots: ['C:/missing'], realpath })).reason, 'outside')
})
