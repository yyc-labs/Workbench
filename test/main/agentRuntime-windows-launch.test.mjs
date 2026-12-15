import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { resolveWindowsLaunch, buildLaunchSpec } = loadTsModule('src/core/electron/main/agent-runtime/connection/process-manager.ts')

const env = {
  ComSpec: 'C:\\Windows\\system32\\cmd.exe',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  PATH: 'C:\\tools;C:\\npm',
}

test('Windows shim：PATH+PATHEXT 找到 .cmd，用 cmd /d /s /c 包装并 verbatim', () => {
  const exists = (path) => path === 'C:\\npm\\codebuddy.CMD'
  const launch = resolveWindowsLaunch('codebuddy', ['--acp'], env, 'win32', exists)
  assert.equal(launch.command, 'C:\\Windows\\system32\\cmd.exe')
  assert.equal(launch.windowsVerbatimArguments, true)
  assert.deepEqual(launch.args, ['/d', '/s', '/c', '""C:\\npm\\codebuddy.CMD" "--acp""'])
})

test('Windows exe：解析到 .exe 直接启动，不包 shell', () => {
  const exists = (path) => path === 'C:\\tools\\agent.EXE'
  const launch = resolveWindowsLaunch('agent', ['--version'], env, 'win32', exists)
  assert.equal(launch.command, 'C:\\tools\\agent.EXE')
  assert.deepEqual(launch.args, ['--version'])
  assert.equal(launch.windowsVerbatimArguments, undefined)
})

test('Windows 绝对 .cmd 路径：同样走 cmd 包装，参数保留空格', () => {
  const launch = resolveWindowsLaunch('C:\\Users\\me\\.qoder-cn\\entry\\qodercn.cmd', ['--help'], env, 'win32', () => false)
  assert.equal(launch.command, 'C:\\Windows\\system32\\cmd.exe')
  assert.equal(launch.args[3], '""C:\\Users\\me\\.qoder-cn\\entry\\qodercn.cmd" "--help""')
})

test('非 Windows：原样返回命令与参数', () => {
  const launch = resolveWindowsLaunch('codebuddy', ['--acp'], env, 'linux', () => {
    throw new Error('should not probe filesystem')
  })
  assert.deepEqual(launch, { command: 'codebuddy', args: ['--acp'] })
})

test('buildLaunchSpec：Windows 经解析后传递 verbatim 标记，WSL 不受影响', () => {
  const launch = buildLaunchSpec(
    {
      connectionId: 'c1',
      env: { kind: 'windows' },
      cwd: 'D:\\proj',
      command: { command: 'C:\\npm\\agent.cmd', args: ['--acp'], env: { ACP_LOG: '1' } },
    },
    env,
    { platform: 'win32', gitBashPath: null },
  )
  assert.equal(launch.command, 'C:\\Windows\\system32\\cmd.exe')
  assert.equal(launch.windowsVerbatimArguments, true)
  assert.equal(launch.env.ACP_LOG, '1')

  const wsl = buildLaunchSpec({ connectionId: 'c2', env: { kind: 'wsl', distro: 'Ubuntu' }, cwd: '/home/me/proj', command: { command: 'codebuddy', args: ['--acp'] } }, env)
  assert.equal(wsl.command, 'wsl.exe')
  assert.equal(wsl.windowsVerbatimArguments, undefined)
})
