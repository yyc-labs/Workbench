import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stubElectronApp } from '../helpers/electron-app-stub.mjs'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

/**
 * 加密库落盘层的幂等性：重复写入相同值不能重写文件（DPAPI 每次加密结果都不同，
 * 所以“先解密比对再决定要不要写”是幂等性的关键）。用 base64 伪装 safeStorage。
 */
const userDataDir = mkdtempSync(join(tmpdir(), 'workbench-secret-store-'))
stubElectronApp(userDataDir, {
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    // 真实 DPAPI 遇到“不是自己加密的密文”（换机器 / 换用户）会抛错，stub 也抛。
    decryptString: (buffer) => {
      const text = buffer.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('decrypt failed')
      return text.slice('enc:'.length)
    },
  },
})

const { writeSecretMap, readSecretMap, removeSecrets, isSecretStoreAvailable } = loadTsModule('src/core/electron/main/secret-store.ts')

const storePath = join(userDataDir, 'secrets.v1.json')
const readStoreFile = () => readFileSync(storePath, 'utf-8')

test('writeSecretMap round-trips through the encrypted store', () => {
  assert.equal(isSecretStoreAvailable(), true)
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a', 'localAgent.model.m1.apiKey': 'key-b' })
  assert.deepEqual(readSecretMap(), {
    'aiGateway.provider.pa.apiKey': 'key-a',
    'localAgent.model.m1.apiKey': 'key-b',
  })
  // 落盘内容必须是密文，不能出现明文。
  const raw = readStoreFile()
  assert.equal(raw.includes('key-a'), false)
  assert.equal(raw.includes('key-b'), false)
})

test('re-writing identical values does not touch the file (idempotent)', () => {
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a', 'localAgent.model.m1.apiKey': 'key-b' })
  const before = readStoreFile()
  const beforeMtime = statSync(storePath).mtimeMs

  // DPAPI 每次加密结果都不同：如果实现是无脑重写，这里文件和 mtime 都会变。
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a', 'localAgent.model.m1.apiKey': 'key-b' })
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a' })

  assert.equal(readStoreFile(), before)
  assert.equal(statSync(storePath).mtimeMs, beforeMtime)
})

test('updating one secret keeps the others', () => {
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a', 'localAgent.model.m1.apiKey': 'key-b' })
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a2' })
  assert.deepEqual(readSecretMap(), {
    'aiGateway.provider.pa.apiKey': 'key-a2',
    'localAgent.model.m1.apiKey': 'key-b',
  })
})

test('removeSecrets deletes only the requested keys', () => {
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': 'key-a', 'localAgent.model.m1.apiKey': 'key-b' })
  removeSecrets(['aiGateway.provider.pa.apiKey'])
  assert.deepEqual(readSecretMap(), { 'localAgent.model.m1.apiKey': 'key-b' })
})

test('removeSecrets is a no-op for unknown keys and empty lists', () => {
  writeSecretMap({ 'localAgent.model.m1.apiKey': 'key-b' })
  const before = readStoreFile()
  removeSecrets([])
  removeSecrets(['does.not.exist'])
  assert.equal(readStoreFile(), before)
  assert.deepEqual(readSecretMap(), { 'localAgent.model.m1.apiKey': 'key-b' })
})

test('empty values are ignored instead of being stored', () => {
  const before = readStoreFile()
  writeSecretMap({ 'aiGateway.provider.pa.apiKey': '' })
  assert.equal(readStoreFile(), before)
})

test('an unreadable store entry is skipped instead of breaking the whole map', () => {
  writeSecretMap({ 'localAgent.model.m1.apiKey': 'key-b' })
  const parsed = JSON.parse(readStoreFile())
  // 模拟“解不开的旧密文”（换机器 / 换用户场景），不能拖垮其它条目。
  parsed['broken.key'] = { ciphertext: Buffer.from('garbage::no-prefix').toString('base64'), updatedAt: Date.now() }
  writeFileSync(storePath, JSON.stringify(parsed, null, 2), 'utf-8')

  const map = readSecretMap()
  assert.equal(map['localAgent.model.m1.apiKey'], 'key-b')
  assert.equal(Object.prototype.hasOwnProperty.call(map, 'broken.key'), false)
})

test('cleanup the temp userData directory', () => {
  rmSync(userDataDir, { recursive: true, force: true })
})
