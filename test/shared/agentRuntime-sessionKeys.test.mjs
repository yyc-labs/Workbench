import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { sha256Hex, canonicalJson, safeSegment, deriveConnectionId, sessionStorageSegment, sessionStoragePath, sessionRefKey, normalizeSessionRef, dedupeSessionRefs, sortSessionRefs, childSessionRef } = loadTsModule('src/core/shared/agentRuntime/sessionKeys.ts')

// ── SHA-256 ────────────────────────────────────────────────

test('sha256Hex: 标准测试向量', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1')
})

test('sha256Hex: UTF-8 中文与多块输入稳定', () => {
  const once = sha256Hex('中文会话标识🙂'.repeat(200))
  const twice = sha256Hex('中文会话标识🙂'.repeat(200))
  assert.equal(once.length, 64)
  assert.match(once, /^[0-9a-f]{64}$/)
  assert.equal(once, twice)
})

// ── canonicalJson ──────────────────────────────────────────

test('canonicalJson: 对象键排序、嵌套稳定、跳过 undefined', () => {
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }))
  assert.equal(canonicalJson({ b: { d: undefined, c: 3 }, a: [1, undefined, 2] }), '{"a":[1,null,2],"b":{"c":3}}')
  assert.equal(canonicalJson('x'), '"x"')
  assert.throws(() => canonicalJson({ fn: () => 1 }))
})

// ── connectionId ──────────────────────────────────────────

const baseKey = {
  agentId: 'QoderCN',
  projectId: 'proj-1',
  env: { kind: 'windows' },
  cwd: 'D:\\tools\\ide-electron',
  configFingerprint: 'cmd=qodercn|args=--acp',
}

test('deriveConnectionId: 稳定、可读前缀、随配置变化', () => {
  const id = deriveConnectionId(baseKey)
  assert.equal(id, deriveConnectionId({ ...baseKey }))
  assert.match(id, /^qodercn-[0-9a-f]{16}$/)
  assert.notEqual(id, deriveConnectionId({ ...baseKey, projectId: 'proj-2' }))
  assert.notEqual(id, deriveConnectionId({ ...baseKey, configFingerprint: 'cmd=qodercn|args=--acp-v2' }))
  assert.notEqual(id, deriveConnectionId({ ...baseKey, env: { kind: 'wsl', distro: 'Ubuntu' } }))
})

test('deriveConnectionId: 配置字段顺序不影响结果', () => {
  const reordered = { configFingerprint: baseKey.configFingerprint, cwd: baseKey.cwd, env: baseKey.env, projectId: baseKey.projectId, agentId: baseKey.agentId }
  assert.equal(deriveConnectionId(baseKey), deriveConnectionId(reordered))
})

// ── safeSegment ───────────────────────────────────────────

test('safeSegment: 分隔符、控制字符、结尾点与空格', () => {
  assert.equal(safeSegment('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j')
  assert.equal(safeSegment('name. . '), 'name')
  assert.equal(safeSegment('a\u0000b'), 'a_b')
})

test('safeSegment: Windows 保留名与空值兜底', () => {
  assert.equal(safeSegment('CON'), '_CON')
  assert.equal(safeSegment('nul.txt'), '_nul.txt')
  assert.equal(safeSegment('..'), '_')
  assert.equal(safeSegment('   '), '_')
  assert.equal(safeSegment('', { fallback: '_unknown' }), '_unknown')
})

test('safeSegment: 超长前缀 + 摘要后缀且长度受限', () => {
  const long = 'x'.repeat(200)
  const segment = safeSegment(long)
  assert.ok(segment.length <= 64)
  assert.match(segment, /^x+-[0-9a-f]{8}$/)
  assert.equal(segment, safeSegment(long))
  assert.notEqual(segment, safeSegment(`${long}y`))
})

// ── 存储路径 ──────────────────────────────────────────────

const ref = { agentId: 'qodercn', connectionId: 'qodercn-0123456789abcdef', projectId: 'proj-1', sessionId: 'session-a' }

test('sessionStorageSegment: 32 位十六进制且不泄露原始 sessionId', () => {
  const segment = sessionStorageSegment(ref)
  assert.match(segment, /^[0-9a-f]{32}$/)
  assert.ok(!segment.includes(ref.sessionId))
  assert.equal(segment, sessionStorageSegment({ ...ref }))
  assert.notEqual(segment, sessionStorageSegment({ ...ref, sessionId: 'session-b' }))
  assert.notEqual(segment, sessionStorageSegment({ ...ref, connectionId: 'other-connection' }))
})

test('sessionStoragePath: 安全目录段，未知项目用 _unknown', () => {
  assert.equal(sessionStoragePath(ref), `qodercn/proj-1/${sessionStorageSegment(ref)}`)
  assert.equal(sessionStoragePath({ ...ref, projectId: null }), `qodercn/_unknown/${sessionStorageSegment(ref)}`)
  assert.ok(!sessionStoragePath({ ...ref, sessionId: '../escape' }).includes('..'))
  assert.ok(!sessionStoragePath({ ...ref, agentId: 'CON' }).startsWith('CON'))
})

// ── 复合键 / 去重 / 排序 ──────────────────────────────────

test('sessionRefKey: 不同字段组合不歧义，projectId null 与空串等价', () => {
  assert.equal(sessionRefKey(ref), sessionRefKey({ ...ref }))
  assert.equal(sessionRefKey({ ...ref, projectId: '' }), sessionRefKey({ ...ref, projectId: null }))
  assert.notEqual(sessionRefKey(ref), sessionRefKey({ ...ref, agentId: 'other' }))
  assert.notEqual(sessionRefKey(ref), sessionRefKey({ ...ref, connectionId: 'other' }))
  assert.notEqual(sessionRefKey(ref), sessionRefKey({ ...ref, sessionId: 'other' }))
})

test('normalizeSessionRef: 去空白，空关键 id 抛错', () => {
  assert.deepEqual(normalizeSessionRef({ ...ref, agentId: ' qodercn ', projectId: '  ' }), { ...ref, projectId: null })
  assert.throws(() => normalizeSessionRef({ ...ref, sessionId: '  ' }))
})

test('dedupeSessionRefs / sortSessionRefs: 稳定去重与排序', () => {
  const a = { ...ref, sessionId: 'b' }
  const b = { ...ref, sessionId: 'a' }
  const deduped = dedupeSessionRefs([a, b, { ...a }])
  assert.equal(deduped.length, 2)
  assert.deepEqual(
    sortSessionRefs([a, b]).map((item) => item.sessionId),
    ['a', 'b'],
  )
})

test('childSessionRef: 继承父会话身份，只替换 sessionId', () => {
  assert.deepEqual(childSessionRef(ref, 'child-1'), { ...ref, sessionId: 'child-1' })
})
