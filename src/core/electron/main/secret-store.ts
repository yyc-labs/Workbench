import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'

/**
 * 应用级密钥库：所有需要持久化的密钥都经 Electron safeStorage（Windows 上是 DPAPI）
 * 加密后落盘为 base64，明文只存在于内存和渲染层展示（“只有在应用里看才是正常的”）。
 *
 * 与 doc-link-secret-store.ts 的差别：这里是按逻辑键存放的通用键值库，
 * 键由 config-secrets.ts 的 CONFIG_SECRET_KEYS 生成。
 */

type SecretRecord = {
  ciphertext: string
  updatedAt: number
}

type SecretMap = Record<string, SecretRecord>

const SECRET_FILE = 'secrets.v1.json'

function secretFilePath(): string {
  return join(app.getPath('userData'), SECRET_FILE)
}

/** 系统加密是否可用；不可用时调用方必须放弃加密（保持原样，绝不能把密钥丢掉）。 */
export function isSecretStoreAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function readStore(): SecretMap {
  try {
    const filePath = secretFilePath()
    if (!existsSync(filePath)) return {}
    const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const result: SecretMap = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const record = value as Partial<SecretRecord>
      if (typeof record.ciphertext !== 'string' || !record.ciphertext) continue
      result[key] = {
        ciphertext: record.ciphertext,
        updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : Date.now(),
      }
    }
    return result
  } catch {
    return {}
  }
}

function writeStore(map: SecretMap): void {
  const filePath = secretFilePath()
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(filePath, JSON.stringify(map, null, 2), 'utf-8')
}

function encryptSecret(value: string): string {
  return safeStorage.encryptString(value).toString('base64')
}

function decryptSecret(ciphertextBase64: string): string {
  return safeStorage.decryptString(Buffer.from(ciphertextBase64, 'base64'))
}

/**
 * 读取并解密所有密钥。单条解密失败（换了机器/用户、DPAPI 失效）只跳过该条，
 * 不让整个密钥库变成不可用。
 */
export function readSecretMap(): Record<string, string> {
  if (!isSecretStoreAvailable()) return {}
  const store = readStore()
  const result: Record<string, string> = {}
  for (const [key, record] of Object.entries(store)) {
    try {
      result[key] = decryptSecret(record.ciphertext)
    } catch {
      // 解不开就地丢弃：上层会用 config.json 里的兜底值或让用户重填。
    }
  }
  return result
}

/**
 * 写入/更新密钥（merge 语义：只增改不删除，避免误删导致密钥永久丢失）。
 * 值未变化的条目不会重新加密写盘。
 */
export function writeSecretMap(entries: Record<string, string>): void {
  if (!isSecretStoreAvailable()) return
  const incoming = Object.entries(entries).filter(([, value]) => typeof value === 'string' && value)
  if (incoming.length === 0) return

  const store = readStore()
  let changed = false
  for (const [key, value] of incoming) {
    const existing = store[key]
    if (existing) {
      try {
        if (decryptSecret(existing.ciphertext) === value) continue
      } catch {
        // 解不开（换机器 / DPAPI 失效）就当需要重写。
      }
    }
    store[key] = { ciphertext: encryptSecret(value), updatedAt: Date.now() }
    changed = true
  }
  if (!changed) return
  writeStore(store)
}

/**
 * 删除指定密钥（用户主动清空某些字段时用）。不存在的键会被忽略，一次写盘。
 */
export function removeSecrets(keys: readonly string[]): void {
  if (keys.length === 0) return
  const store = readStore()
  let changed = false
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(store, key)) continue
    delete store[key]
    changed = true
  }
  if (!changed) return
  writeStore(store)
}
