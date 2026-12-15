import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildLaunchSpec, AgentProcessManager } = loadTsModule('src/core/electron/main/agent-runtime/connection/process-manager.ts')

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
    this.pid = 4242
    this.written = ''
    this.stdin.on('data', (chunk) => {
      this.written += chunk.toString()
    })
  }

  kill() {
    this.emit('exit', null, 'SIGTERM')
  }
}

function createManager() {
  const spawned = []
  const children = []
  const manager = new AgentProcessManager({
    spawn: (command, args, options) => {
      const child = new FakeChild()
      spawned.push({ command, args, options, child })
      children.push(child)
      return child
    },
    stderrTailLines: 3,
  })
  return { manager, spawned, children }
}

const windowsSpec = {
  connectionId: 'conn-1',
  env: { kind: 'windows' },
  cwd: 'D:\\proj',
  command: { command: 'agent-binary', args: ['--acp'], env: { ACP_LOG: '1' } },
}

test('buildLaunchSpec: Windows 直接 spawn，env 注入覆盖', () => {
  const launch = buildLaunchSpec(windowsSpec, { PATH: '/bin' }, { platform: 'win32', gitBashPath: null })
  assert.equal(launch.command, 'agent-binary')
  assert.deepEqual(launch.args, ['--acp'])
  assert.equal(launch.cwd, 'D:\\proj')
  assert.equal(launch.env.PATH, '/bin')
  assert.equal(launch.env.ACP_LOG, '1')
})

test('buildLaunchSpec: Windows 把 Git Bash 前置到 PATH，避免裸 bash 命中 System32 的 WSL 启动器', () => {
  const bash = 'C:\\Program Files\\Git\\bin\\bash.exe'
  const launch = buildLaunchSpec(windowsSpec, { PATH: 'C:\\Windows\\system32;C:\\tools', Path: 'C:\\Windows\\system32;C:\\tools' }, { platform: 'win32', gitBashPath: bash })
  assert.equal(launch.env.PATH, `C:\\Program Files\\Git\\bin;C:\\Windows\\system32;C:\\tools`)
  assert.equal(launch.env.Path, undefined)
  assert.equal(launch.env.SHELL, bash)
  assert.equal(launch.env.CLAUDE_CODE_GIT_BASH_PATH, bash)

  const already = buildLaunchSpec(windowsSpec, { PATH: 'c:\\program files\\git\\bin;C:\\Windows' }, { platform: 'win32', gitBashPath: bash })
  assert.equal(already.env.PATH, 'c:\\program files\\git\\bin;C:\\Windows')
})

test('buildLaunchSpec: WSL 经 wsl.exe，cwd 翻译为 Linux 路径', () => {
  const launch = buildLaunchSpec({ ...windowsSpec, env: { kind: 'wsl', distro: 'Ubuntu' } })
  assert.equal(launch.command, 'wsl.exe')
  assert.deepEqual(launch.args, ['-d', 'Ubuntu', '--cd', '/mnt/d/proj', '-e', 'agent-binary', '--acp'])
  assert.equal(launch.cwd, undefined)
})

test('AgentProcessManager: stdout 按行切帧，stderr 保留尾部，write 补换行', () => {
  const { manager, spawned, children } = createManager()
  const handle = manager.start(windowsSpec)
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].command, 'agent-binary')
  assert.equal(spawned[0].options.cwd, 'D:\\proj')

  const lines = []
  handle.onLine((line) => lines.push(line))
  children[0].stdout.write('{"a":1}\n{"b"')
  assert.deepEqual(lines, ['{"a":1}'])
  children[0].stdout.write(':2}\n')
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}'])

  children[0].stderr.write('e1\ne2\ne3\ne4\n')
  assert.deepEqual(handle.stderrTail(), ['e2', 'e3', 'e4'])

  handle.write('hello')
  assert.equal(children[0].written, 'hello\n')
})

test('AgentProcessManager: 同一 connectionId 复用未退出进程，退出后可重建', () => {
  const { manager, children } = createManager()
  const first = manager.start(windowsSpec)
  assert.equal(manager.start(windowsSpec), first)
  children[0].emit('exit', 0, null)
  assert.equal(manager.size, 0)

  const second = manager.start(windowsSpec)
  assert.notEqual(second, first)
  children[1].emit('exit', 0, null)
})

test('AgentProcessManager: exit 回调携带 code / signal', () => {
  const { manager, children } = createManager()
  const handle = manager.start(windowsSpec)
  const exits = []
  handle.onExit((info) => exits.push(info))
  children[0].emit('exit', 3, null)
  assert.deepEqual(exits, [{ code: 3, signal: null }])
})
