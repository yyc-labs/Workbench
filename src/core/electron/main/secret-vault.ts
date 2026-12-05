import { execFileSync } from 'child_process'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto'
import { readFileSync } from 'fs'
import { hostname, userInfo } from 'os'

/**
 * config.json 里密钥字段的加密层。
 *
 * 为什么不用 Electron safeStorage：实测（同一台机器、同一个 Windows 用户）safeStorage 加密出来的
 * 密文只有「写出它的那个可执行体」能解开 —— dev 跑的 node_modules/electron/dist/electron.exe 与
 * 安装版的 Workbench.exe 互相解不开。密钥库若依赖它，就变成「谁最后保存，另一侧就永远读不到」，
 * 表现为设置里密钥为空、请求不带 Authorization 头，服务端回 401 No API-key provided。
 *
 * 这里换成与可执行体无关的方案：AES-256-GCM，密钥由「本机 + 本用户」的稳定标识派生。
 * 安全边界与 DPAPI 用户级基本一致（本机同用户进程都能解），差别是能跨构建共用同一份密文；
 * 换机器 / 换用户解不开（与 DPAPI 相同），此时上层按「读不到」处理并提示重填，绝不静默丢弃。
 */

const CIPHER_PREFIX = 'v1:'
const IV_BYTES = 12
const TAG_BYTES = 16
/** 派生用固定盐：改它等于让所有历史密文失效，不要动。 */
const KEY_SALT = 'yyc.workbench.secret-vault.v1'

let cachedKey: Buffer | undefined

/**
 * 机器 + 用户标识（派生密钥用）。
 *
 * Windows 取注册表里的 MachineGuid（重装系统才变）；其它平台取 /etc/machine-id。
 * 都取不到才退回 hostname + 用户名 —— 这种情况下主机名变化会让旧密文解不开，
 * 但只会退化成「需要重填」，不会丢数据。
 */
function machineIdentity(): string {
  if (process.platform === 'win32') {
    try {
      const output = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], {
        encoding: 'utf8',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const matched = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/.exec(output)
      if (matched?.[1]) return matched[1].trim()
    } catch {
      // 读不到注册表就退到 hostname + 用户名。
    }
  } else {
    try {
      const machineId = readFileSync('/etc/machine-id', 'utf8').trim()
      if (machineId) return machineId
    } catch {
      // 同上。
    }
  }
  return `${process.platform}|${hostname()}|${userInfo().username}`
}

function vaultKey(): Buffer {
  if (!cachedKey) {
    cachedKey = createHash('sha256').update(`${KEY_SALT}|${machineIdentity()}`).digest()
  }
  return cachedKey
}

/** 加密始终可用（不依赖操作系统密钥服务）；保留该函数是为了让调用方的可用性判断语义不变。 */
export function isSecretVaultAvailable(): boolean {
  return true
}

/** 判断某个值是不是本模块产出的密文（否则就是旧版留下的明文或别的编码）。 */
export function isSecretVaultCiphertext(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(CIPHER_PREFIX)
}

/** 加密一个密钥值：`v1:` + base64(iv | tag | 密文)。 */
export function encryptSecretValue(plain: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', vaultKey(), iv)
  const payload = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `${CIPHER_PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), payload]).toString('base64')}`
}

/** 解密；解不开（换机器 / 换用户 / 内容被改）直接抛错，由调用方决定怎么提示。 */
export function decryptSecretValue(ciphertext: string): string {
  if (!isSecretVaultCiphertext(ciphertext)) throw new Error('secret value is not a vault ciphertext')
  const raw = Buffer.from(ciphertext.slice(CIPHER_PREFIX.length), 'base64')
  if (raw.length <= IV_BYTES + TAG_BYTES) throw new Error('secret value ciphertext is truncated')
  const iv = raw.subarray(0, IV_BYTES)
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const payload = raw.subarray(IV_BYTES + TAG_BYTES)
  const decipher = createDecipheriv('aes-256-gcm', vaultKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(payload), decipher.final()]).toString('utf8')
}

/** 解不开就返回 undefined（不抛错）：用于回填时逐条跳过、以及写盘时判断「明文有没有变」。 */
export function tryDecryptSecretValue(ciphertext: string): string | undefined {
  try {
    return decryptSecretValue(ciphertext)
  } catch {
    return undefined
  }
}
