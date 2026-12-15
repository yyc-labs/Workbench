import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { HostFilesystemService } = loadTsModule('src/core/electron/main/agent-runtime/host/filesystem.ts')
const { HostTerminalService } = loadTsModule('src/core/electron/main/agent-runtime/host/terminal.ts')

function createFs(overrides = {}) {
  const files = new Map([
    ['C:/proj/a.txt', 'line1\nline2\nline3'],
    ['C:/outside/b.txt', 'outside'],
  ])
  const writes = []
  const backups = []
  const approvals = []
  const service = new HostFilesystemService({
    roots: () => ['C:/proj'],
    realpath: async (path) => path,
    readFile: async (path) => {
      if (!files.has(path)) throw new Error('ENOENT')
      return files.get(path)
    },
    writeFile: async (path, content) => {
      files.set(path, content)
      writes.push([path, content])
    },
    lstat: async (path) => {
      if (overrides.lstat) return overrides.lstat(path)
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return { isSymbolicLink: false, isFile: true, size: files.get(path).length, dev: 1, ino: 1 }
    },
    ...(overrides.open ? { open: overrides.open } : {}),
    ...(overrides.isWriteExcluded ? { isWriteExcluded: overrides.isWriteExcluded } : {}),
    backup: async (input) => {
      if (overrides.backupThrows) throw new Error('backup failed')
      backups.push(input.path)
      return { backupId: 'b1' }
    },
    approve: async (input) => {
      approvals.push(input)
      return overrides.approve === true
    },
    maxReadBytes: overrides.maxReadBytes,
    maxWriteBytes: overrides.maxWriteBytes,
    maxBackupBytes: overrides.maxBackupBytes,
  })
  return { service, files, writes, backups, approvals }
}

test('Filesystem: 项目内读取与按行截取', async () => {
  const { service } = createFs()
  assert.equal((await service.readTextFile({ path: 'C:/proj/a.txt' })).content, 'line1\nline2\nline3')
  assert.equal((await service.readTextFile({ path: 'C:/proj/a.txt', line: 2, limit: 1 })).content, 'line2')
})

test('Filesystem: 项目外读取默认拒绝，审批通过后放行', async () => {
  const denied = createFs()
  await assert.rejects(denied.service.readTextFile({ path: 'C:/outside/b.txt' }), (error) => error.code === 'outside')
  assert.equal(denied.approvals.length, 1)

  const allowed = createFs({ approve: true })
  assert.equal((await allowed.service.readTextFile({ path: 'C:/outside/b.txt' })).content, 'outside')
})

test('Filesystem: 写入前备份，备份失败中止写入', async () => {
  const ok = createFs()
  await ok.service.writeTextFile({ path: 'C:/proj/a.txt', content: 'new' })
  assert.deepEqual(ok.backups, ['C:/proj/a.txt'])
  assert.deepEqual(ok.writes, [['C:/proj/a.txt', 'new']])

  const failed = createFs({ backupThrows: true })
  await assert.rejects(failed.service.writeTextFile({ path: 'C:/proj/a.txt', content: 'x' }), (error) => error.code === 'io')
  assert.equal(failed.writes.length, 0)
})

test('Filesystem: 读写体积上限与非法路径', async () => {
  const limited = createFs({ maxReadBytes: 5, maxWriteBytes: 3 })
  await assert.rejects(limited.service.readTextFile({ path: 'C:/proj/a.txt' }), (error) => error.code === 'too-large')
  await assert.rejects(limited.service.writeTextFile({ path: 'C:/proj/a.txt', content: 'abcd' }), (error) => error.code === 'too-large')
  await assert.rejects(limited.service.readTextFile({ path: 'relative.txt' }), (error) => error.code === 'invalid')
})

test('Filesystem: 项目排除规则只作用于写，命中直接 denied', async () => {
  const excluded = createFs({ isWriteExcluded: (path) => path.endsWith('/.git/config') })
  await assert.rejects(excluded.service.writeTextFile({ path: 'C:/proj/.git/config', content: 'x' }), (error) => error.code === 'denied')
  assert.equal(excluded.writes.length, 0)
  assert.equal(excluded.backups.length, 0)

  // 读不套用排除规则（D9）。
  const readable = createFs({ isWriteExcluded: () => true })
  assert.equal((await readable.service.readTextFile({ path: 'C:/proj/a.txt' })).content, 'line1\nline2\nline3')
})

test('Filesystem: 新文件不备份；软链接与超大目标跳过备份并标记 permanent', async () => {
  const created = createFs({
    lstat: async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    },
  })
  await created.service.writeTextFile({ path: 'C:/proj/new.txt', content: 'new' })
  assert.equal(created.backups.length, 0)
  assert.deepEqual(created.writes, [['C:/proj/new.txt', 'new']])

  const symlink = createFs({ lstat: async () => ({ isSymbolicLink: true, isFile: false, size: 10, dev: 1, ino: 2 }) })
  await symlink.service.writeTextFile({ path: 'C:/proj/link.txt', content: 'x' })
  assert.equal(symlink.backups.length, 0)

  const huge = createFs({ maxBackupBytes: 4, lstat: async () => ({ isSymbolicLink: false, isFile: true, size: 5, dev: 1, ino: 3 }) })
  await huge.service.writeTextFile({ path: 'C:/proj/big.txt', content: 'x' })
  assert.equal(huge.backups.length, 0)
})

test('Filesystem: 项目外不可备份对象审批上下文带 permanent', async () => {
  const outside = createFs({
    approve: true,
    lstat: async (path) => {
      if (path.startsWith('C:/outside')) return { isSymbolicLink: true, isFile: false, size: 1, dev: 1, ino: 4 }
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    },
  })
  await outside.service.writeTextFile({ path: 'C:/outside/link.txt', content: 'x' })
  assert.equal(outside.approvals.length, 1)
  assert.equal(outside.approvals[0].permanent, true)
})

test('Filesystem: TOCTOU best-effort，打开后 dev/ino 变化中止写入', async () => {
  const mismatched = createFs({
    lstat: async () => ({ isSymbolicLink: false, isFile: true, size: 3, dev: 1, ino: 10 }),
    open: async () => ({
      stat: async () => ({ isSymbolicLink: false, isFile: true, size: 3, dev: 1, ino: 99 }),
      readAll: async () => 'line1\nline2\nline3',
      write: async () => {},
      close: async () => {},
    }),
  })
  await assert.rejects(mismatched.service.writeTextFile({ path: 'C:/proj/a.txt', content: 'new' }), (error) => error.code === 'io' && /changed/.test(error.message))

  const ok = createFs({
    lstat: async () => ({ isSymbolicLink: false, isFile: true, size: 3, dev: 1, ino: 10 }),
    open: async () => ({
      stat: async () => ({ isSymbolicLink: false, isFile: true, size: 3, dev: 1, ino: 10 }),
      readAll: async () => 'line1\nline2\nline3',
      write: async () => {},
      close: async () => {},
    }),
  })
  assert.equal((await ok.service.readTextFile({ path: 'C:/proj/a.txt' })).content, 'line1\nline2\nline3')
  await ok.service.writeTextFile({ path: 'C:/proj/a.txt', content: 'new' })
})

function createTerminal(overrides = {}) {
  const created = []
  const approvals = []
  const killed = []
  const spawn = (input) => {
    const dataListeners = []
    const exitListeners = []
    const child = {
      pid: 4321,
      killed: null,
      onData: (listener) => dataListeners.push(listener),
      onExit: (listener) => exitListeners.push(listener),
      kill: (signal) => {
        child.killed = signal
      },
      emitData: (chunk) => {
        for (const listener of dataListeners) listener(chunk)
      },
      emitExit: (code, signal) => {
        for (const listener of exitListeners) listener(code, signal)
      },
    }
    created.push({ input, child })
    return child
  }
  const service = new HostTerminalService({
    spawn,
    roots: () => ['C:/proj'],
    realpath: async (path) => path,
    approve: async (input) => {
      approvals.push(input)
      return overrides.approve === true
    },
    killTree: async (pid) => {
      killed.push(pid)
    },
    maxOutputBytes: 1024,
  })
  return { service, created, approvals, killed }
}

test('Terminal: 输出截断、退出状态与 release', async () => {
  const { service, created, approvals } = createTerminal({ approve: true })
  const { terminalId } = await service.create({ command: 'echo', args: ['hi'], cwd: 'C:/proj' })
  assert.equal(approvals.length, 0)
  assert.equal(created[0].input.cwd, 'C:/proj')

  created[0].child.emitData('a'.repeat(1500))
  const output = service.output(terminalId)
  assert.equal(output.output.length, 1024)
  assert.equal(output.truncated, true)

  const waiting = service.waitForExit(terminalId)
  created[0].child.emitExit(0, null)
  assert.deepEqual(await waiting, { exitCode: 0, signal: null })
  assert.deepEqual(service.output(terminalId).exitStatus, { exitCode: 0, signal: null })

  await service.release(terminalId)
  assert.equal(service.size, 0)
})

test('Terminal: 项目内命令不再重复审批，critical 直接拒绝', async () => {
  const { service, created, approvals } = createTerminal({ approve: true })
  await service.create({ command: 'echo', args: ['hi'], cwd: 'C:/proj' })
  assert.equal(approvals.length, 0)
  assert.equal(created.length, 1)

  await assert.rejects(service.create({ command: 'rm -rf /', cwd: 'C:/proj' }), (error) => error.code === 'denied')
  assert.equal(created.length, 1)
})

test('Terminal: 项目外 cwd 仍需审批', async () => {
  const denied = createTerminal({ approve: false })
  await assert.rejects(denied.service.create({ command: 'echo', cwd: 'C:/outside' }), (error) => error.code === 'denied')
  assert.equal(denied.created.length, 0)

  const allowed = createTerminal({ approve: true })
  await allowed.service.create({ command: 'echo', cwd: 'C:/outside' })
  assert.equal(allowed.approvals.length, 1)
  assert.equal(allowed.approvals[0].path, 'C:/outside')
  assert.equal(allowed.approvals[0].command, 'echo')
  assert.equal(allowed.created.length, 1)
})

test('Terminal: spawn 失败返回 io 错误，不抛未捕获异常', async () => {
  let fireError = () => {}
  let markSpawnCalled = () => {}
  const spawnCalled = new Promise((resolve) => {
    markSpawnCalled = resolve
  })
  const service = new HostTerminalService({
    spawn: () => {
      const errorListeners = []
      const child = {
        onData: () => {},
        onExit: () => {},
        onSpawn: () => {},
        onError: (listener) => errorListeners.push(listener),
        kill: () => {},
      }
      fireError = (error) => {
        for (const listener of errorListeners) listener(error)
      }
      markSpawnCalled()
      return child
    },
    roots: () => ['C:/proj'],
    realpath: async (path) => path,
    approve: async () => true,
  })

  const pending = service.create({ command: 'ls -la', cwd: 'C:/proj' })
  await spawnCalled
  fireError(Object.assign(new Error('spawn ls -la ENOENT'), { code: 'ENOENT' }))
  await assert.rejects(pending, (error) => error.code === 'io' && /ENOENT/.test(error.message))
  assert.equal(service.size, 0)
})

test('Terminal: kill 回收进程树，waitForExit 超时', async () => {
  const { service, created, killed } = createTerminal({ approve: true })
  const { terminalId } = await service.create({ command: 'sleep', cwd: 'C:/proj' })
  await service.kill(terminalId)
  assert.deepEqual(killed, [4321])

  const other = await service.create({ command: 'sleep', cwd: 'C:/proj' })
  await assert.rejects(service.waitForExit(other.terminalId, 5), (error) => error.code === 'io')
  assert.equal(created.length, 2)
})

test('Filesystem: roots 按会话作用域解析，只 realpath 会话根，不触碰其它项目根', async () => {
  const realpathCalls = []
  const rootsCalls = []
  const service = new HostFilesystemService({
    roots: (sessionId) => {
      rootsCalls.push(sessionId)
      return sessionId === 'sess-1' ? ['C:/proj'] : ['\\wsl.localhost\Ubuntu\home\me\other']
    },
    realpath: async (path) => {
      realpathCalls.push(path)
      if (path.startsWith('\\wsl.localhost')) throw new Error('must not touch sleeping WSL root')
      return path
    },
    readFile: async () => 'ok',
  })
  const result = await service.readTextFile({ path: 'C:/proj/a.txt', sessionId: 'sess-1' })
  assert.equal(result.content, 'ok')
  assert.deepEqual(rootsCalls, ['sess-1'])
  assert.deepEqual(realpathCalls, ['C:/proj', 'C:/proj/a.txt'])
})

test('Terminal: roots 按会话作用域解析，不 realpath 其它项目根', async () => {
  const realpathCalls = []
  const rootsCalls = []
  const created = []
  const service = new HostTerminalService({
    spawn: (input) => {
      created.push(input)
      return { onData: () => {}, onExit: () => {}, kill: () => {} }
    },
    roots: (sessionId) => {
      rootsCalls.push(sessionId)
      return sessionId === 'sess-1' ? ['C:/proj'] : ['\\wsl.localhost\Ubuntu\home\me\other']
    },
    realpath: async (path) => {
      realpathCalls.push(path)
      if (path.startsWith('\\wsl.localhost')) throw new Error('must not touch sleeping WSL root')
      return path
    },
    approve: async () => false,
  })
  const { terminalId } = await service.create({ command: 'echo hi', cwd: 'C:/proj', sessionId: 'sess-1' })
  assert.equal(terminalId, 'host-term-1')
  assert.deepEqual(rootsCalls, ['sess-1'])
  assert.ok(realpathCalls.every((path) => path === 'C:/proj'))
  assert.equal(created[0].sessionId, 'sess-1')
})

test('Terminal: 会话未识别时使用连接 scope 作为根，不回落其它项目', async () => {
  const rootsCalls = []
  const created = []
  const scope = { projectId: 'pusvhe0', cwd: 'C:/repos/zzh/ai4s-frontend' }
  const service = new HostTerminalService({
    spawn: (input) => {
      created.push(input)
      return { onData: () => {}, onExit: () => {}, kill: () => {} }
    },
    roots: (sessionId, requestScope) => {
      rootsCalls.push({ sessionId, scope: requestScope })
      return requestScope?.cwd ? [requestScope.cwd] : []
    },
    realpath: async (path) => path,
    approve: async () => false,
  })
  await service.create({ command: 'pwd', sessionId: 'unknown-session', scope })
  assert.deepEqual(rootsCalls, [{ sessionId: 'unknown-session', scope }])
  assert.equal(created[0].cwd, scope.cwd)
})

test('Terminal: 无会话且无连接 scope 时直接拒绝，不使用任意项目 cwd', async () => {
  const created = []
  const service = new HostTerminalService({
    spawn: (input) => {
      created.push(input)
      return { onData: () => {}, onExit: () => {}, kill: () => {} }
    },
    roots: () => [],
    realpath: async (path) => path,
    approve: async () => false,
  })
  await assert.rejects(service.create({ command: 'pwd' }), (error) => error.code === 'invalid')
  assert.equal(created.length, 0)
})

test('Filesystem: 连接 scope 透传到 roots，避免按无会话请求回落到任意项目', async () => {
  const rootsCalls = []
  const scope = { projectId: 'pusvhe0', cwd: 'C:/repos/zzh/ai4s-frontend' }
  const service = new HostFilesystemService({
    roots: (sessionId, requestScope) => {
      rootsCalls.push({ sessionId, scope: requestScope })
      return requestScope?.cwd ? [requestScope.cwd] : []
    },
    realpath: async (path) => path,
    readFile: async () => 'ok',
    writeFile: async () => undefined,
    lstat: async () => ({ isSymbolicLink: false, isFile: true, size: 2, dev: 1, ino: 1 }),
  })
  assert.equal((await service.readTextFile({ path: 'C:/repos/zzh/ai4s-frontend/a.txt', sessionId: 'unknown-session', scope })).content, 'ok')
  await service.writeTextFile({ path: 'C:/repos/zzh/ai4s-frontend/a.txt', content: 'x', sessionId: 'unknown-session', scope })
  assert.deepEqual(rootsCalls, [
    { sessionId: 'unknown-session', scope },
    { sessionId: 'unknown-session', scope },
  ])
})
