import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CommandJournal } = loadTsModule('src/core/electron/main/remote-gateway/router/command-journal.ts')
const { DeviceRegistry } = loadTsModule('src/core/electron/main/remote-gateway/storage/devices.ts')

test('command journal deduplicates request ids and keeps terminal results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-journal-'))
  try {
    const journal = new CommandJournal(dir, { now: () => 1000 })
    const started = journal.begin('device', 'req-1', 'agent.send')
    assert.equal(started.status, 'accepted')
    journal.markRunning('device', 'req-1', 'run-1')
    assert.equal(journal.get('device', 'req-1')?.status, 'running')
    journal.complete('device', 'req-1', { ok: true, runId: 'run-1' })
    assert.deepEqual(journal.get('device', 'req-1')?.result, { ok: true, runId: 'run-1' })

    const reopened = new CommandJournal(dir, { now: () => 2000 })
    assert.equal(reopened.get('device', 'req-1')?.status, 'completed')
    assert.deepEqual(reopened.get('device', 'req-1')?.result, { ok: true, runId: 'run-1' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('in-flight commands become unknown after a restart instead of replaying', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-journal-'))
  try {
    const journal = new CommandJournal(dir, { now: () => 1000 })
    journal.begin('device', 'req-2', 'agent.create')
    journal.markRunning('device', 'req-2')

    const reopened = new CommandJournal(dir, { now: () => 2000 })
    const record = reopened.get('device', 'req-2')
    assert.equal(record?.status, 'unknown')
    assert.equal(record?.result, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('device registry persists devices and keeps revoked records for audit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'workbench-devices-'))
  try {
    const registry = new DeviceRegistry(dir)
    registry.add({
      deviceId: 'd1',
      name: 'Pixel',
      platform: 'android',
      publicKeySpki: 'spki',
      scopes: ['system:read', 'agent:send', 'bogus'],
      pairedAt: 1,
      lastSeenAt: 1,
    })
    registry.touch('d1', '192.168.1.5', 10)
    registry.revoke('d1', 20)

    const reopened = new DeviceRegistry(dir)
    const device = reopened.find('d1')
    assert.equal(device?.lastIp, '192.168.1.5')
    assert.equal(device?.revokedAt, 20)
    assert.deepEqual(device?.scopes, ['system:read', 'agent:send'])
    assert.equal(reopened.activeDevices().length, 0)
    assert.equal(reopened.list().length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
