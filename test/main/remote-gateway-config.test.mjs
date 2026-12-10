import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { defaultRemoteGatewayConfig, isLoopbackIPv4, isPrivateIPv4, normalizeRemoteGatewayConfig } = loadTsModule('src/core/electron/main/remote-gateway/gateway-config.ts')

test('remote gateway config defaults to disabled on the standard port', () => {
  assert.deepEqual(defaultRemoteGatewayConfig(), { enabled: false, port: 43128, bindAddress: undefined, auditLog: true, filesPush: 'auto' })
})

test('remote gateway config clamps ports and normalizes bind address', () => {
  assert.equal(normalizeRemoteGatewayConfig({ port: 0 }).port, 43128)
  assert.equal(normalizeRemoteGatewayConfig({ port: 70000 }).port, 43128)
  assert.equal(normalizeRemoteGatewayConfig({ port: 5000.9 }).port, 5000)
  assert.equal(normalizeRemoteGatewayConfig({ port: '4321' }).port, 4321)
  assert.equal(normalizeRemoteGatewayConfig({ enabled: 'yes' }).enabled, false)
  assert.equal(normalizeRemoteGatewayConfig({ bindAddress: '  ' }).bindAddress, undefined)
  assert.equal(normalizeRemoteGatewayConfig({ bindAddress: ' 192.168.1.10 ' }).bindAddress, '192.168.1.10')
  assert.equal(normalizeRemoteGatewayConfig(null).port, 43128)
})

test('audit log stays on unless it is explicitly turned off', () => {
  assert.equal(normalizeRemoteGatewayConfig({}).auditLog, true)
  assert.equal(normalizeRemoteGatewayConfig({ auditLog: 'no' }).auditLog, true)
  assert.equal(normalizeRemoteGatewayConfig({ auditLog: false }).auditLog, false)
})

test('file push mode defaults to auto and only accepts on/off', () => {
  assert.equal(normalizeRemoteGatewayConfig({}).filesPush, 'auto')
  assert.equal(normalizeRemoteGatewayConfig({ filesPush: 'on' }).filesPush, 'on')
  assert.equal(normalizeRemoteGatewayConfig({ filesPush: 'off' }).filesPush, 'off')
  assert.equal(normalizeRemoteGatewayConfig({ filesPush: 'auto' }).filesPush, 'auto')
  assert.equal(normalizeRemoteGatewayConfig({ filesPush: 'nope' }).filesPush, 'auto')
})

test('private IPv4 detection covers RFC1918 ranges only', () => {
  for (const address of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.20']) {
    assert.equal(isPrivateIPv4(address), true, address)
  }
  for (const address of ['172.15.0.1', '172.32.0.1', '8.8.8.8', '127.0.0.1', '192.169.1.1', 'not-an-ip']) {
    assert.equal(isPrivateIPv4(address), false, address)
  }
})

test('loopback detection accepts 127/8 with valid octets', () => {
  for (const address of ['127.0.0.1', '127.1.2.3', '127.255.255.254']) {
    assert.equal(isLoopbackIPv4(address), true, address)
  }
  for (const address of ['127.0.0.256', '126.0.0.1', '10.0.0.1', '::1', 'localhost']) {
    assert.equal(isLoopbackIPv4(address), false, address)
  }
})
