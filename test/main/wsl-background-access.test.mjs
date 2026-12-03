import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { wslDistroFromUncPath } = loadTsModule('src/core/infrastructure/environment/wsl.ts')

// 通过 require 缓存拿到 wslBridge 单例后打桩，避免测试真的去 spawn wsl.exe。
const requireTs = createRequire(import.meta.url)
const { wslBridge } = requireTs(resolveFromRepo('src/core/electron/main/wsl-bridge.ts'))
const runningDistros = new Set()
let probeCalls = 0
wslBridge.isDistroRunning = (distro) => {
  probeCalls += 1
  return runningDistros.has(String(distro).toLowerCase())
}

const { isAsleepWslPath, isBackgroundAccessAllowed, isWslDistroRunning } = loadTsModule('src/core/electron/main/wsl-background-access.ts')

const win32Only = process.platform !== 'win32'

test('wslDistroFromUncPath parses WSL shares only', () => {
  assert.equal(wslDistroFromUncPath(String.raw`\\wsl.localhost\Ubuntu\home\me`), 'Ubuntu')
  assert.equal(wslDistroFromUncPath(String.raw`\\wsl$\Debian\home\me`), 'Debian')
  assert.equal(wslDistroFromUncPath('D:\\tools\\repo'), null)
  assert.equal(wslDistroFromUncPath('/home/me/repo'), null)
})

test('windows drive paths are always background-accessible', () => {
  assert.equal(isBackgroundAccessAllowed('D:\\tools\\repo'), true)
  assert.equal(isAsleepWslPath('D:\\tools\\repo'), false)
})

test('asleep WSL share is denied for background access', { skip: win32Only }, () => {
  assert.equal(isBackgroundAccessAllowed(String.raw`\\wsl.localhost\Ubuntu-sleep\home`), false)
})

test('running WSL share is allowed for background access', { skip: win32Only }, () => {
  runningDistros.add('ubuntu-awake')
  assert.equal(isBackgroundAccessAllowed(String.raw`\\wsl.localhost\Ubuntu-awake\home`), true)
})

test('distro running state is probed once within the TTL', { skip: win32Only }, () => {
  const before = probeCalls
  isWslDistroRunning('Ubuntu-cache')
  isWslDistroRunning('Ubuntu-cache')
  assert.equal(probeCalls - before, 1)
})
