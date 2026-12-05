import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

/**
 * 一键恢复密钥的挑值规则：
 * - 只从历史快照里补，且只补调用方给出的「当前为空」的键；
 * - 同一键多份来源取最新的；
 * - 读取失败 / 没有明文的快照要跳过，不能中断整轮。
 */
const { listSecretRecoveryCandidates, buildSecretRecoveryPlan } = loadTsModule('src/core/electron/main/config/config-secret-recovery.ts')

function writeSnapshot(dir, name, config, mtimeSeconds) {
  const path = join(dir, name)
  writeFileSync(path, JSON.stringify(config, null, 2), 'utf8')
  const time = new Date(mtimeSeconds * 1000)
  utimesSync(path, time, time)
  return path
}

const modelWithKey = (apiKey) => ({ id: 'm1', name: 'M1', protocol: 'openai_chat', baseUrl: 'https://example.invalid/v1', model: 'm1', apiKey })

test('collects plaintext keys from snapshots, newest first, skipping empty ones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-secret-recovery-'))
  try {
    const configPath = join(dir, 'project-launcher-config.json')
    writeFileSync(configPath, JSON.stringify({ localAgent: { models: [] } }), 'utf8')

    writeSnapshot(dir, 'project-launcher-config.json.daily-20261204', { localAgent: { models: [modelWithKey('old-key')] } }, 1000)
    writeSnapshot(dir, 'project-launcher-config.json.daily-20261205', { localAgent: { models: [modelWithKey('new-key')] } }, 2000)
    // 没有明文的快照不应进入候选
    writeSnapshot(dir, 'project-launcher-config.json.bak', { localAgent: { models: [modelWithKey('')] } }, 3000)
    // 无关文件不参与
    writeSnapshot(dir, 'unrelated.json', { localAgent: { models: [modelWithKey('nope')] } }, 4000)

    const candidates = listSecretRecoveryCandidates(configPath)
    assert.deepEqual(
      candidates.map((item) => item.name),
      ['project-launcher-config.json.daily-20261205', 'project-launcher-config.json.daily-20261204'],
    )

    const plan = buildSecretRecoveryPlan(['localAgent.model.m1.apiKey'], candidates)
    assert.equal(plan.fills['localAgent.model.m1.apiKey'], 'new-key')
    assert.deepEqual(plan.sources, ['project-launcher-config.json.daily-20261205'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('only fills the keys the caller reports as empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-secret-recovery-'))
  try {
    const configPath = join(dir, 'project-launcher-config.json')
    writeFileSync(configPath, '{}', 'utf8')
    writeSnapshot(dir, 'project-launcher-config.json.bak', { localAgent: { models: [modelWithKey('from-backup')] }, aiCommit: { apiKey: 'ai-key' } }, 1000)

    const candidates = listSecretRecoveryCandidates(configPath)
    const plan = buildSecretRecoveryPlan(['aiCommit.apiKey'], candidates)
    assert.deepEqual(Object.keys(plan.fills), ['aiCommit.apiKey'])
    assert.equal(plan.fills['localAgent.model.m1.apiKey'], undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unreadable snapshots are skipped instead of aborting the scan', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-secret-recovery-'))
  try {
    const configPath = join(dir, 'project-launcher-config.json')
    writeFileSync(configPath, '{}', 'utf8')
    writeFileSync(join(dir, 'project-launcher-config.json.corrupt-1.json'), '{ not json', 'utf8')
    writeSnapshot(dir, 'project-launcher-config.json.daily-20261205', { aiCommit: { apiKey: 'good' } }, 2000)

    const candidates = listSecretRecoveryCandidates(configPath)
    assert.equal(candidates.length, 1)
    assert.equal(buildSecretRecoveryPlan(['aiCommit.apiKey'], candidates).fills['aiCommit.apiKey'], 'good')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
