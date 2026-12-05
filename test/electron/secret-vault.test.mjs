import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

/**
 * config.json 里密钥密文层的契约：
 * - 与可执行体无关（同一台机器同一用户，任何进程都能解开）——这里靠“同进程多次解密”和
 *   “模块重新加载后仍能解开”覆盖；真正的跨可执行体验证在手工排查里做过（dev vs 安装版）；
 * - 落盘内容不含明文；
 * - 解不开时抛出 / tryDecrypt 返回 undefined，绝不返回半截字符串。
 */
const { encryptSecretValue, decryptSecretValue, tryDecryptSecretValue, isSecretVaultCiphertext, isSecretVaultAvailable } = loadTsModule('src/core/electron/main/secret-vault.ts')

test('vault encryption is available without OS key service', () => {
  assert.equal(isSecretVaultAvailable(), true)
})

test('encrypt/decrypt round-trips and never stores plaintext', () => {
  const plain = 'sk-test-1234567890'
  const cipher = encryptSecretValue(plain)
  assert.equal(isSecretVaultCiphertext(cipher), true)
  assert.equal(cipher.includes(plain), false)
  assert.equal(decryptSecretValue(cipher), plain)
})

test('same plaintext encrypts to different ciphertext (random IV)', () => {
  const first = encryptSecretValue('sk-same')
  const second = encryptSecretValue('sk-same')
  assert.notEqual(first, second)
  assert.equal(decryptSecretValue(first), decryptSecretValue(second))
})

test('a fresh module load derives the same key (migration/prod-dev parity)', async () => {
  const plain = 'sk-stable-across-processes'
  const cipher = encryptSecretValue(plain)
  // 清掉 require 缓存模拟另一个进程启动：派生密钥只依赖机器 + 用户，必须能解开。
  const reloaded = loadTsModule('src/core/electron/main/secret-vault.ts')
  assert.equal(reloaded.decryptSecretValue(cipher), plain)
})

test('tampered ciphertext fails instead of returning garbage', () => {
  const cipher = encryptSecretValue('sk-tamper')
  const body = Buffer.from(cipher.slice(3), 'base64')
  body[body.length - 1] ^= 0xff
  const tampered = `v1:${body.toString('base64')}`
  assert.throws(() => decryptSecretValue(tampered))
  assert.equal(tryDecryptSecretValue(tampered), undefined)
})

test('legacy or malformed values are not treated as vault ciphertext', () => {
  // 旧版 safeStorage 密文（DPAPI 的 base64，前缀是 v10）；明文也不能被当成密文。
  assert.equal(isSecretVaultCiphertext('djEwAAAA'), false)
  assert.equal(isSecretVaultCiphertext('sk-plain-text'), false)
  assert.equal(isSecretVaultCiphertext(undefined), false)
  assert.equal(tryDecryptSecretValue('djEwAAAA'), undefined)
  assert.equal(tryDecryptSecretValue('v1:'), undefined)
  assert.equal(tryDecryptSecretValue('v1:not-base64!!'), undefined)
})
