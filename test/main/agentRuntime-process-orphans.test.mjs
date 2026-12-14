import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AgentProcessManager } = loadTsModule('src/core/electron/main/agent-runtime/connection/process-manager.ts')

function waitExit(child, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs)
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal })
    })
  })
}

function spawnIdleNode() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })
  return new Promise((resolve) => child.once('spawn', () => resolve(child)))
}

async function waitForRecord(pidDir, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const files = await readdir(pidDir).catch(() => [])
    for (const file of files) {
      if (!file.endsWith('.json')) continue
      try {
        const record = JSON.parse(await readFile(join(pidDir, file), 'utf8'))
        if (predicate(record)) return record
      } catch {
        /* 写入过程中读到半截文件，稍后重试 */
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return null
}

class FakeChild extends EventEmitter {
  constructor(pid) {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
    this.pid = pid
  }

  kill() {
    this.emit('exit', null, 'SIGTERM')
  }
}

const windowsSpec = {
  connectionId: 'conn-1',
  env: { kind: 'windows' },
  cwd: 'D:\\proj',
  command: { command: 'agent-binary', args: ['--acp'], env: {} },
}

test('cleanupOrphans: 回收上次遗留且映像匹配的进程，并清理登记文件', async () => {
  const pidDir = await mkdtemp(join(tmpdir(), 'agent-runtime-orphans-'))
  const child = await spawnIdleNode()
  try {
    const record = { connectionId: 'qodercn-deadbeef', pid: child.pid, image: basename(process.execPath), startedAt: Date.now() }
    await writeFile(join(pidDir, 'qodercn-deadbeef.json'), JSON.stringify(record), 'utf8')

    const manager = new AgentProcessManager({ pidDir })
    const exitPromise = waitExit(child)
    const killed = await manager.cleanupOrphans()
    assert.equal(killed, 1)
    const exit = await exitPromise
    assert.ok(exit, 'orphan process should terminate')
    assert.deepEqual(await readdir(pidDir), [])
  } finally {
    child.kill('SIGKILL')
    await rm(pidDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('cleanupOrphans: 登记不存在的 PID 只清理文件，不报错', async () => {
  const pidDir = await mkdtemp(join(tmpdir(), 'agent-runtime-orphans-'))
  try {
    await writeFile(join(pidDir, 'stale.json'), JSON.stringify({ connectionId: 'stale', pid: 999999, image: 'node.exe', startedAt: 1 }), 'utf8')
    await writeFile(join(pidDir, 'broken.json'), '{broken', 'utf8')
    const manager = new AgentProcessManager({ pidDir })
    assert.equal(await manager.cleanupOrphans(), 0)
    assert.deepEqual(await readdir(pidDir), [])
  } finally {
    await rm(pidDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('cleanupOrphans: 包装层已死时仍按后代记录回收真正的 agent 进程', async () => {
  const pidDir = await mkdtemp(join(tmpdir(), 'agent-runtime-orphans-'))
  const child = await spawnIdleNode()
  try {
    const record = {
      connectionId: 'codebuddy-deadbeef',
      targets: [
        { pid: 999998, image: 'cmd.exe' },
        { pid: child.pid, image: basename(process.execPath) },
      ],
      startedAt: Date.now(),
    }
    await writeFile(join(pidDir, 'codebuddy-deadbeef.json'), JSON.stringify(record), 'utf8')

    const manager = new AgentProcessManager({ pidDir })
    const exitPromise = waitExit(child)
    assert.equal(await manager.cleanupOrphans(), 1)
    assert.ok(await exitPromise, 'recorded descendant should terminate')
    assert.deepEqual(await readdir(pidDir), [])
  } finally {
    child.kill('SIGKILL')
    await rm(pidDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('cleanupOrphans: 命令行不一致视为 PID 已被复用，不杀', async () => {
  const pidDir = await mkdtemp(join(tmpdir(), 'agent-runtime-orphans-'))
  const child = await spawnIdleNode()
  const killedPids = []
  try {
    const record = {
      connectionId: 'reused-pid',
      targets: [{ pid: child.pid, image: basename(process.execPath), commandLine: 'codebuddy --acp' }],
      startedAt: Date.now(),
    }
    await writeFile(join(pidDir, 'reused-pid.json'), JSON.stringify(record), 'utf8')

    const manager = new AgentProcessManager({
      pidDir,
      listProcesses: async () => [{ pid: child.pid, parentPid: 1, image: basename(process.execPath), commandLine: 'node unrelated-script.js' }],
      killTree: async (pid) => killedPids.push(pid),
    })
    assert.equal(await manager.cleanupOrphans(), 0)
    assert.deepEqual(killedPids, [])
    assert.deepEqual(await readdir(pidDir), [])
  } finally {
    child.kill('SIGKILL')
    await rm(pidDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('cleanupOrphans: 命令行一致时按记录回收', async () => {
  const pidDir = await mkdtemp(join(tmpdir(), 'agent-runtime-orphans-'))
  const child = await spawnIdleNode()
  const killedPids = []
  try {
    const commandLine = 'node codebuddy --acp'
    const record = {
      connectionId: 'match-pid',
      targets: [{ pid: child.pid, image: basename(process.execPath), commandLine }],
      startedAt: Date.now(),
    }
    await writeFile(join(pidDir, 'match-pid.json'), JSON.stringify(record), 'utf8')

    const manager = new AgentProcessManager({
      pidDir,
      listProcesses: async () => [{ pid: child.pid, parentPid: 1, image: basename(process.execPath), commandLine }],
      killTree: async (pid) => killedPids.push(pid),
    })
    assert.equal(await manager.cleanupOrphans(), 1)
    assert.deepEqual(killedPids, [child.pid])
  } finally {
    child.kill('SIGKILL')
    await rm(pidDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('start: 异步补录后代链，stop 后登记文件删除', async () => {
  const pidDir = await mkdtemp(join(tmpdir(), 'agent-runtime-orphans-'))
  const realRoot = await spawnIdleNode()
  const fakeChild = new FakeChild(realRoot.pid)
  const grandchildPid = 999997
  try {
    const manager = new AgentProcessManager({
      pidDir,
      spawn: () => fakeChild,
      descendantCaptureDelaysMs: [10, 30],
      listProcesses: async () => [
        { pid: realRoot.pid, parentPid: 1, image: basename(process.execPath), commandLine: 'cmd.exe wrapper' },
        { pid: grandchildPid, parentPid: realRoot.pid, image: 'node.exe', commandLine: 'codebuddy --acp' },
      ],
      killTree: async () => undefined,
    })
    manager.start(windowsSpec)

    const record = await waitForRecord(pidDir, (item) => Array.isArray(item.targets) && item.targets.some((target) => target.pid === grandchildPid))
    assert.ok(record, 'descendant should be recorded')
    assert.ok(record.targets.some((target) => target.pid === realRoot.pid))
    const descendant = record.targets.find((target) => target.pid === grandchildPid)
    assert.equal(descendant.image, 'node.exe')
    assert.equal(descendant.commandLine, 'codebuddy --acp')

    await manager.stop('conn-1', 'test done')
    assert.deepEqual(await readdir(pidDir), [])
  } finally {
    realRoot.kill('SIGKILL')
    await rm(pidDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
