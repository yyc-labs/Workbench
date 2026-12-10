import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { HostIdentityManager } = loadTsModule('src/core/electron/main/remote-gateway/host-identity.ts')
const { RemoteGatewayService } = loadTsModule('src/core/electron/main/remote-gateway/remote-gateway-service.ts')

function createTempDir() {
  return mkdtempSync(join(tmpdir(), 'workbench-gateway-interface-'))
}

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`),
    decryptString: (buffer) => buffer.toString().slice(4),
    getSelectedStorageBackend: () => 'dpapi',
  }
}

function sanIpsOf(certPem) {
  const san = new X509Certificate(certPem).subjectAltName ?? ''
  return [...san.matchAll(/IP Address:(\d{1,3}(?:\.\d{1,3}){3})/g)].map((match) => match[1]).sort()
}

test('host identity re-issues the certificate in place when the address set changes', async () => {
  const dir = createTempDir()
  let addresses = ['192.168.1.20']
  try {
    const manager = new HostIdentityManager({
      storageDir: dir,
      safeStorage: fakeSafeStorage(),
      listAddresses: () => addresses,
      now: () => Date.now(),
    })

    const first = await manager.ensure()
    assert.equal(first.mode, 'persistent')
    assert.deepEqual(sanIpsOf(first.certPem), ['192.168.1.20'])

    // 运行中换到手机热点网段：同一把私钥重签，SPKI 指纹不变，SAN 立即包含新地址。
    addresses = ['192.168.1.20', '172.20.10.3']
    const refreshed = await manager.ensure()
    assert.equal(refreshed.spkiFingerprint, first.spkiFingerprint)
    assert.notEqual(refreshed.certPem, first.certPem)
    assert.deepEqual(sanIpsOf(refreshed.certPem), ['172.20.10.3', '192.168.1.20'])

    // 地址集合没变时不重签，避免每次状态刷新都换证书。
    const again = await manager.ensure()
    assert.equal(again.certPem, refreshed.certPem)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pairing payload advertises only the interface the user picked', async () => {
  const dir = createTempDir()
  const config = {
    projects: [],
    theme: 'system',
    remoteGateway: { enabled: true, port: 45232, bindAddress: '127.0.0.1' },
  }
  const service = new RemoteGatewayService({
    userDataPath: dir,
    loadConfig: () => config,
    updateConfig: async (patch) => {
      Object.assign(config, patch)
      return config
    },
    approvals: { list: () => [], respond: () => true },
    localAgent: {
      listRuns: async () => [],
      listArchivedThreads: async () => [],
      getThread: async () => [],
    },
    safeStorage: fakeSafeStorage(),
    appVersion: 'test',
    emitRendererEvent: () => undefined,
    now: () => Date.now(),
  })

  try {
    const status = await service.start(false)
    assert.equal(status.running, true, status.error)
    assert.deepEqual(status.pairing?.addresses, [{ ip: '127.0.0.1', port: status.port }])
  } finally {
    await service.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('refuses to start on a public bind address', async () => {
  const dir = createTempDir()
  const config = {
    projects: [],
    theme: 'system',
    remoteGateway: { enabled: true, port: 45233, bindAddress: '8.8.8.8' },
  }
  const service = new RemoteGatewayService({
    userDataPath: dir,
    loadConfig: () => config,
    updateConfig: async (patch) => {
      Object.assign(config, patch)
      return config
    },
    approvals: { list: () => [], respond: () => true },
    localAgent: {
      listRuns: async () => [],
      listArchivedThreads: async () => [],
      getThread: async () => [],
    },
    safeStorage: fakeSafeStorage(),
    appVersion: 'test',
    emitRendererEvent: () => undefined,
    now: () => Date.now(),
  })

  try {
    const status = await service.start(false)
    assert.equal(status.running, false)
    assert.match(status.error ?? '', /Refusing to listen/)
  } finally {
    await service.shutdown()
    rmSync(dir, { recursive: true, force: true })
  }
})
