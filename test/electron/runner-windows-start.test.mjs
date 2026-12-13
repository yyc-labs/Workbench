import assert from 'node:assert/strict'
import Module from 'node:module'
import test from 'node:test'
import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { ProcessManager } = loadTsModule('src/core/electron/main/runner.ts')
// The automation-shell resolution probes real shells (machine-dependent, and
// the default prefers PowerShell). The runner captured the shell module's
// exports at require time — patch that instance in place, pinning cmd, so the
// absolute-path assertion below stays deterministic.
const windowsShellPath = resolveFromRepo('src/core/electron/main/shell/windows-shell.ts')
const windowsShellModule = Module._cache[windowsShellPath].exports
windowsShellModule.buildWindowsAutomationShellLaunch = (command) => ({
  shell: { kind: 'cmd', command: 'cmd.exe' },
  args: ['/d', '/c', command],
})

const windowsCapability = {
  hostPlatform: 'windows',
  backend: 'direct-pty',
  hasPty: true,
  hasWslInstalled: false,
  hasWsl: false,
  hasTmux: false,
  wslDistro: undefined,
  wslShell: 'bash',
  wslEnv: undefined,
}

function withPlatform(platform, fn) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
}

function createFakePty() {
  return {
    onData: () => undefined,
    onExit: () => undefined,
    resize: () => undefined,
    write: () => undefined,
    kill: () => undefined,
  }
}

test('Windows direct-pty backend starts host-native instead of POSIX bash', () => {
  const manager = new ProcessManager(windowsCapability)
  let hostNativeArgs = null
  let startWithPtyCalled = false

  manager.startHostNative = (...args) => {
    hostNativeArgs = args
    return true
  }
  manager.startWithPty = () => {
    startWithPtyCalled = true
    return false
  }

  const started = withPlatform('win32', () => manager.start('project-1', 'npm run dev', 'D:\\repo'))

  assert.equal(started, true)
  // startHostNative(projectId, command, cwd, initialSize)：初始尺寸透传，未提供时为 undefined
  assert.deepEqual(hostNativeArgs, ['project-1', 'npm run dev', 'D:\\repo', undefined])
  assert.equal(startWithPtyCalled, false)
})

test('start forwards initialSize so the pty spawns at the panel viewport size', () => {
  const manager = new ProcessManager(windowsCapability)
  let forwardedSize = null

  manager.startHostNative = (...args) => {
    forwardedSize = args[3]
    return true
  }

  const started = withPlatform('win32', () => manager.start('project-1', 'npm run dev', 'D:\\repo', false, { cols: 175, rows: 12 }))

  assert.equal(started, true)
  assert.deepEqual(forwardedSize, { cols: 175, rows: 12 })
})

test('host-native pty spawns with the forwarded initial size', () => {
  const manager = new ProcessManager(windowsCapability)
  let spawnOptions = null

  manager.getPtySpawn = () => (_command, _args, options) => {
    spawnOptions = options
    return createFakePty()
  }

  const started = withPlatform('win32', () => manager.start('project-3', 'echo hi', 'D:\\repo', false, { cols: 120, rows: 30 }))

  assert.equal(started, true)
  assert.equal(spawnOptions.cols, 120)
  assert.equal(spawnOptions.rows, 30)
  // Terminal capability declaration: 256 color + truecolor so Agent TUIs don't downgrade.
  assert.equal(spawnOptions.name, 'xterm-256color')
  assert.equal(spawnOptions.env.TERM, 'xterm-256color')
  assert.equal(spawnOptions.env.COLORTERM, 'truecolor')
  assert.equal(spawnOptions.env.TERM_PROGRAM, 'Workbench')
  assert.equal(spawnOptions.env.FORCE_HYPERLINK, '1')
})

test('Windows host-native pty uses absolute cmd path for packaged environments', () => {
  const manager = new ProcessManager(windowsCapability)
  const originalSystemRoot = process.env.SystemRoot
  const originalComSpec = process.env.ComSpec
  const originalLowerComspec = process.env.comspec
  let spawnedCommand = null

  process.env.SystemRoot = 'C:\\Windows'
  delete process.env.ComSpec
  delete process.env.comspec
  manager.getPtySpawn = () => (command) => {
    spawnedCommand = command
    return createFakePty()
  }

  try {
    const started = withPlatform('win32', () => manager.start('project-2', 'echo hi', 'D:\\repo', false))

    assert.equal(started, true)
    assert.equal(spawnedCommand, 'C:\\Windows\\System32\\cmd.exe')
  } finally {
    if (originalSystemRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = originalSystemRoot
    }
    if (originalComSpec === undefined) {
      delete process.env.ComSpec
    } else {
      process.env.ComSpec = originalComSpec
    }
    if (originalLowerComspec === undefined) {
      delete process.env.comspec
    } else {
      process.env.comspec = originalLowerComspec
    }
  }
})

test('POSIX direct-pty declares terminal capabilities and overrides inherited TERM', () => {
  const posixCapability = { ...windowsCapability, hostPlatform: 'linux', hasWsl: false, backend: 'direct-pty' }
  const manager = new ProcessManager(posixCapability)
  let spawnOptions = null

  manager.getPtySpawn = () => (_file, _args, options) => {
    spawnOptions = options
    return createFakePty()
  }

  const originalTerm = process.env.TERM
  process.env.TERM = 'dumb'
  try {
    const started = withPlatform('linux', () => manager.start('project-posix', 'echo hi', '/repo', false))
    assert.equal(started, true)
    assert.equal(spawnOptions.name, 'xterm-256color', 'node-pty POSIX uses name over env.TERM')
    assert.equal(spawnOptions.env.TERM, 'xterm-256color', 'inherited dumb TERM must be overridden')
    assert.equal(spawnOptions.env.COLORTERM, 'truecolor')
    assert.equal(spawnOptions.env.TERM_PROGRAM, 'Workbench')
    assert.equal(spawnOptions.env.FORCE_HYPERLINK, '1')
  } finally {
    if (originalTerm === undefined) {
      delete process.env.TERM
    } else {
      process.env.TERM = originalTerm
    }
  }
})

test('wslEnvPrefix always injects terminal capability vars and keeps terminal TERM authoritative', () => {
  const manager = new ProcessManager({ ...windowsCapability, wslEnv: undefined })

  const empty = manager.wslEnvPrefix()
  assert.match(empty, /export TERM='xterm-256color'/)
  assert.match(empty, /export COLORTERM='truecolor'/)
  assert.match(empty, /export TERM_PROGRAM='Workbench'/)
  assert.match(empty, /export FORCE_HYPERLINK='1'/)

  const withEnv = new ProcessManager({
    ...windowsCapability,
    wslEnv: { TERM: 'dumb', PATH: '/usr/bin', API: "it's" },
  })
  const prefix = withEnv.wslEnvPrefix()
  assert.match(prefix, /export TERM='xterm-256color'/)
  assert.doesNotMatch(prefix, /export TERM='dumb'/)
  assert.match(prefix, /export PATH='\/usr\/bin'/)
  assert.match(prefix, /export API='it'\\''s'/)
  // Terminal exports come last (highest priority).
  assert.ok(prefix.indexOf("export TERM='xterm-256color'") > prefix.indexOf("export PATH='/usr/bin'"))
})
