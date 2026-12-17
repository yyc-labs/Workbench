import assert from 'node:assert/strict'
import Module from 'node:module'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const stubMetrics = [
  {
    pid: 4321,
    type: 'Browser',
    creationTime: 1700000000000,
    sandboxed: false,
    cpu: { percentCPUUsage: 1.5, idleWakeupsPerSecond: 0, cumulativeCPUUsage: 12.25 },
    memory: { workingSetSize: 100 * 1024, peakWorkingSetSize: 120 * 1024, privateBytes: 80 * 1024 },
  },
  {
    pid: 4322,
    type: 'Tab',
    name: 'Main',
    serviceName: 'renderer',
    creationTime: 1700000001000,
    cpu: { percentCPUUsage: 0.5, idleWakeupsPerSecond: 1 },
    memory: { workingSetSize: 50 * 1024, peakWorkingSetSize: 60 * 1024 },
  },
]

const electronStub = { app: { getAppMetrics: () => stubMetrics } }
const originalLoad = Module._load
Module._load = function loadWithElectronStub(request, parent, isMain) {
  if (request === 'electron') return electronStub
  return originalLoad.call(this, request, parent, isMain)
}

const { collectMemoryDiagnostics } = loadTsModule('src/core/electron/main/diagnostics/memory-diagnostics.ts')

test('memory diagnostics: 汇总主进程 memoryUsage / V8 堆统计与 app.getAppMetrics()', () => {
  const snapshot = collectMemoryDiagnostics()
  assert.equal(snapshot.gcForced, false)
  assert.ok(snapshot.timestamp > 0)
  assert.equal(snapshot.main.pid, process.pid)
  assert.ok(snapshot.main.memoryUsage.rss > 0)
  assert.ok(snapshot.main.memoryUsage.heapTotal > 0)
  assert.ok(snapshot.main.memoryUsage.heapUsed > 0)
  assert.equal(typeof snapshot.main.memoryUsage.arrayBuffers, 'number')
  assert.ok(snapshot.main.heapStatistics.total_heap_size > 0)
  assert.ok(snapshot.main.heapStatistics.heap_size_limit > 0)
  assert.ok(snapshot.main.heapStatistics.used_heap_size > 0)
  assert.ok(Array.isArray(snapshot.main.heapSpaceStatistics))
  assert.ok(snapshot.main.heapSpaceStatistics.length > 0)
  assert.ok(snapshot.main.heapSpaceStatistics.every((space) => typeof space.space_name === 'string'))

  assert.equal(snapshot.appMetrics.length, 2)
  const [browser, tab] = snapshot.appMetrics
  assert.deepEqual(browser, {
    pid: 4321,
    type: 'Browser',
    creationTime: 1700000000000,
    sandboxed: false,
    cpu: { percentCPUUsage: 1.5, idleWakeupsPerSecond: 0, cumulativeCPUUsage: 12.25 },
    memory: { workingSetSize: 100 * 1024, peakWorkingSetSize: 120 * 1024, privateBytes: 80 * 1024 },
  })
  assert.equal(tab.name, 'Main')
  assert.equal(tab.serviceName, 'renderer')
  assert.equal('privateBytes' in tab.memory, false)
  assert.equal('sandboxed' in tab, false)
})

test('memory diagnostics: forceGc 触发 GC 并标记 gcForced', () => {
  const snapshot = collectMemoryDiagnostics({ forceGc: true })
  assert.equal(snapshot.gcForced, true)
  assert.ok(snapshot.main.memoryUsage.heapUsed > 0)
})
