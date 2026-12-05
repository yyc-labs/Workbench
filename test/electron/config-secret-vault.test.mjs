import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { stubElectronApp } from '../helpers/electron-app-stub.mjs'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

/**
 * 密钥落盘的契约（曾出过一次事故）：
 * - 密钥密文必须写在 config.json 的 secretVault 里，dev 与安装版读同一份配置就共用同一份密钥；
 *   放在独立密钥库里会随应用可执行体分裂，表现为“跑完 dev 密钥就没了”。
 * - config.json 里不能出现明文密钥。
 * - 重启（新进程）要能把密钥解回来；用户清空后，密文也要真的删掉，不能“删不掉”。
 */
function loadConfigModule(userDataDir) {
  stubElectronApp(userDataDir)
  return loadTsModule('src/core/electron/main/config.ts')
}

function modelWithKey(apiKey) {
  return {
    id: 'm1',
    name: 'M1',
    protocol: 'openai_chat',
    baseUrl: 'https://example.invalid/v1',
    model: 'm1-model',
    ...(apiKey === undefined ? {} : { apiKey }),
  }
}

test('keys persist as ciphertext inside config.json and survive a restart', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'workbench-config-vault-'))
  const configPath = join(userDataDir, 'project-launcher-config.json')
  try {
    const mod = loadConfigModule(userDataDir)
    await mod.updateConfig({ localAgent: { enabled: true, models: [modelWithKey('sk-vault-secret')] } })
    await mod.flushConfigPersistence()

    // 1) 明文绝不落盘，密文槽位在 config.json 里。
    const raw = readFileSync(configPath, 'utf8')
    assert.equal(raw.includes('sk-vault-secret'), false)
    const onDisk = JSON.parse(raw)
    assert.ok(!onDisk.localAgent.models[0].apiKey)
    const cipher = onDisk.secretVault['localAgent.model.m1.apiKey']
    assert.equal(typeof cipher, 'string')
    assert.ok(cipher.startsWith('v1:'))

    // 2) 模拟重启：全新模块实例 + 同一份磁盘配置，密钥要能解回内存。
    const reloaded = loadConfigModule(userDataDir)
    assert.equal(reloaded.loadConfig().localAgent.models[0].apiKey, 'sk-vault-secret')

    // 3) 用户清空密钥：密文槽位里那一条要真的被删掉（否则下次启动又被回填）。
    const cleared = reloaded.loadConfig().localAgent
    await reloaded.updateConfig({ localAgent: { ...cleared, models: [modelWithKey(undefined)] } })
    await reloaded.flushConfigPersistence()
    const afterClear = JSON.parse(readFileSync(configPath, 'utf8'))
    assert.equal(afterClear.secretVault['localAgent.model.m1.apiKey'], undefined)
    assert.ok(!loadConfigModule(userDataDir).loadConfig().localAgent.models[0].apiKey)
  } finally {
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('recoverSecretsFromBackups refills empty keys from snapshots and never overwrites existing ones', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'workbench-config-vault-'))
  const configPath = join(userDataDir, 'project-launcher-config.json')
  try {
    const mod = loadConfigModule(userDataDir)
    await mod.updateConfig({ localAgent: { enabled: true, models: [modelWithKey('sk-current')] } })
    await mod.flushConfigPersistence()

    // 造一份历史快照：agent 密钥是旧的（不能被盖），aiCommit 密钥当前为空（可以补）。
    writeFileSync(join(userDataDir, 'project-launcher-config.json.daily-20261205'), JSON.stringify({ localAgent: { models: [modelWithKey('sk-stale')] }, aiCommit: { apiKey: 'sk-ai-commit' } }, null, 2), 'utf8')

    const info = loadConfigModule(userDataDir).getSecretRecoveryInfo()
    assert.equal(info.recoverableCount >= 1, true)
    assert.deepEqual(info.sources, ['project-launcher-config.json.daily-20261205'])

    const reloaded = loadConfigModule(userDataDir)
    const result = await reloaded.recoverSecretsFromBackups()
    assert.equal(result.ok, true)
    assert.equal(result.recovered >= 1, true)

    const after = loadConfigModule(userDataDir).loadConfig()
    // 空槽位被补上，已有值保持不变。
    assert.equal(after.aiCommit.apiKey, 'sk-ai-commit')
    assert.equal(after.localAgent.models[0].apiKey, 'sk-current')

    // 写盘后密钥在密文槽位里，config.json 无明文。
    const raw = readFileSync(configPath, 'utf8')
    assert.equal(raw.includes('sk-ai-commit'), false)
    assert.ok(JSON.parse(raw).secretVault['aiCommit.apiKey'].startsWith('v1:'))
  } finally {
    rmSync(userDataDir, { recursive: true, force: true })
  }
})

test('renderer-supplied secretVault cannot overwrite the main-process vault', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'workbench-config-vault-'))
  const configPath = join(userDataDir, 'project-launcher-config.json')
  try {
    const mod = loadConfigModule(userDataDir)
    await mod.updateConfig({ localAgent: { enabled: true, models: [modelWithKey('sk-owner')] } })
    await mod.flushConfigPersistence()
    const cipherBefore = JSON.parse(readFileSync(configPath, 'utf8')).secretVault['localAgent.model.m1.apiKey']

    // 模拟 renderer 拿着过时快照回传（含一条别的密文）：必须被忽略。
    await mod.updateConfig({ secretVault: { 'localAgent.model.m1.apiKey': 'v1:AAAA' } })
    await mod.flushConfigPersistence()

    const after = JSON.parse(readFileSync(configPath, 'utf8'))
    assert.equal(after.secretVault['localAgent.model.m1.apiKey'], cipherBefore)
    assert.equal(loadConfigModule(userDataDir).loadConfig().localAgent.models[0].apiKey, 'sk-owner')
  } finally {
    rmSync(userDataDir, { recursive: true, force: true })
  }
})
