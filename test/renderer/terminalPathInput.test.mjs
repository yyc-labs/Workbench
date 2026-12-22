import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { formatTerminalPathInput, resolveTerminalProjectPath } = loadTsModule('src/core/renderer/lib/terminalPathInput.ts')

test('Windows 项目路径拼成带双引号的绝对路径', () => {
  assert.equal(resolveTerminalProjectPath('D:\\repos\\app', 'src/index.ts'), 'D:\\repos\\app\\src\\index.ts')
  assert.equal(formatTerminalPathInput('D:\\repos\\app', ['src/a b.ts']), '"D:\\repos\\app\\src\\a b.ts"')
})

test('目录尾斜杠在绝对路径中被折叠', () => {
  assert.equal(formatTerminalPathInput('D:\\repos\\app', ['src/folder/']), '"D:\\repos\\app\\src\\folder"')
})

test('多条路径空格分隔并逐条加引号', () => {
  assert.equal(formatTerminalPathInput('D:/repos/app', ['a.ts', 'b c.ts']), '"D:/repos/app/a.ts" "D:/repos/app/b c.ts"')
})

test('WSL UNC 项目路径转成 POSIX 路径', () => {
  assert.equal(resolveTerminalProjectPath('\\\\wsl.localhost\\Ubuntu\\home\\me\\app', 'src/a b.ts'), '/home/me/app/src/a b.ts')
  assert.equal(resolveTerminalProjectPath('\\\\wsl$\\Ubuntu\\home\\me\\app', 'a.ts'), '/home/me/app/a.ts')
})

test('Linux 项目路径保持 POSIX 拼接', () => {
  assert.equal(formatTerminalPathInput('/home/me/app', ['src/a.ts']), '"/home/me/app/src/a.ts"')
})
