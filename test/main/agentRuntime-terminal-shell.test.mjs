import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { composeShellCommandLine, quoteShellArgument, resolveTerminalLaunch, wslProcessGroupPidFile, buildWslProcessGroupKillArgs } = loadTsModule('src/core/electron/main/agent-runtime/host/terminal-shell.ts')

function toPosix(pathValue) {
  return pathValue.replace(/\\/g, '/').toLowerCase()
}

test('composeShellCommandLine: 有 args 时逐项引用，无 args 时保留整行命令行', () => {
  assert.equal(composeShellCommandLine('ls -la', []), 'ls -la')
  assert.equal(composeShellCommandLine('git', ['status', 'a b']), "'git' 'status' 'a b'")
  assert.equal(quoteShellArgument("it's"), "'it'\\''s'")
})

test('Windows 原生：找不到 Git Bash 时明确报错，不回退到 cmd/pwsh', () => {
  assert.throws(
    () => resolveTerminalLaunch({ command: 'ls', args: [], cwd: 'C:/proj', target: { kind: 'windows' } }, { platform: 'win32', env: { PATH: '' }, exists: () => false }),
    (error) => /Git Bash/.test(error.message),
  )
})

test('Windows 原生：从 git.exe 反推 bash.exe，并把命令作为一行 shell 命令执行', () => {
  const exists = (path) => {
    const normalized = toPosix(path)
    return normalized === 'c:/tools/git/cmd/git.exe' || normalized === 'c:/tools/git/bin/bash.exe'
  }
  const launch = resolveTerminalLaunch({ command: 'ls', args: ['-la'], cwd: 'C:/proj', target: { kind: 'windows' } }, { platform: 'win32', env: { PATH: 'C:/tools/Git/cmd', PATHEXT: '.EXE' }, exists })
  assert.equal(toPosix(launch.command), 'c:/tools/git/bin/bash.exe')
  assert.deepEqual(launch.args, ['-lc', "'ls' '-la'"])
  assert.equal(launch.cwd, 'C:/proj')
})

test('WSL：命令在发行版内 bash -lc 执行，cwd 转成 Linux 路径', () => {
  const launch = resolveTerminalLaunch({ command: 'ls -la', args: [], cwd: '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj', target: { kind: 'wsl', distro: 'Ubuntu' } }, { platform: 'win32' })
  assert.equal(launch.command, 'wsl.exe')
  assert.deepEqual(launch.args.slice(0, 4), ['-d', 'Ubuntu', '-e', 'bash'])
  assert.equal(launch.args[5], "cd '/home/me/proj' && ls -la")
  assert.deepEqual(launch.env, { WSL_UTF8: '1' })
})

test('非 Windows 平台：走 sh -c', () => {
  const launch = resolveTerminalLaunch({ command: 'ls -la', args: [], cwd: '/home/me/proj', target: { kind: 'windows' } }, { platform: 'linux' })
  assert.equal(launch.command, 'sh')
  assert.deepEqual(launch.args, ['-c', 'ls -la'])
})

test('WSL 进程组：setsid 启动并把 pgid 写盘，kill 按负 pid 回收并清理', () => {
  const launch = resolveTerminalLaunch({ command: 'sleep 600', args: [], cwd: '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj', target: { kind: 'wsl', distro: 'Ubuntu' }, processGroupToken: 'term-1' }, { platform: 'win32' })
  assert.equal(launch.command, 'wsl.exe')
  assert.deepEqual(launch.args.slice(0, 5), ['-d', 'Ubuntu', '-e', 'setsid', 'bash'])
  const script = launch.args[6]
  assert.match(script, /^cd '\/home\/me\/proj' && echo \$\$ > '\/tmp\/yc-agent-term-term-1\.pid' && sleep 600$/)

  const killArgs = buildWslProcessGroupKillArgs('Ubuntu', 'term-1')
  assert.deepEqual(killArgs.slice(0, 5), ['-d', 'Ubuntu', '-e', 'bash', '-lc'])
  assert.match(killArgs[5], /kill -TERM -"\$pid"/)
  assert.match(killArgs[5], /rm -f '\/tmp\/yc-agent-term-term-1\.pid'/)
})

test('WSL 进程组：非法 token 直接拒绝，避免 shell 注入', () => {
  assert.throws(
    () => wslProcessGroupPidFile('bad token; rm -rf /'),
    (error) => error.code === 'invalid',
  )
  assert.throws(
    () => buildWslProcessGroupKillArgs('Ubuntu', 'a$(id)'),
    (error) => error.code === 'invalid',
  )
})
