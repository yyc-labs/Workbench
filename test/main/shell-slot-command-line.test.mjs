import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildPowerShellCommandLine } = loadTsModule('src/core/electron/main/shell-pool/shell-slot.ts')

const CWDS = ['C:\\Users\\yyc20\\Desktop\\code-work\\大学的课程作业', 'D:\\tools\\ide-electron']

test('powershell pool command line stays ASCII when cwd or command is non-ASCII', () => {
  for (const cwdAbsolute of CWDS) {
    const command = 'Write-Output "你好"; Get-ChildItem'
    const line = buildPowerShellCommandLine({ command, cwdAbsolute, token: 'token-1' })
    // pwsh decodes -Command - stdin with the console input code page; any raw
    // non-ASCII byte can corrupt the statement and hang the shell forever.
    assert.match(line, /^[\x20-\x7e]*$/)
    assert.ok(!line.includes('大学'))
    assert.ok(line.includes(Buffer.from(cwdAbsolute, 'utf8').toString('base64')))
    assert.ok(line.includes(Buffer.from(command, 'utf8').toString('base64')))
  }
})

test('powershell pool command line restores cwd from base64 before running', () => {
  const cwdAbsolute = 'C:\\桌面\\项目'
  const cwdB64 = Buffer.from(cwdAbsolute, 'utf8').toString('base64')
  const line = buildPowerShellCommandLine({ command: 'Get-Location', cwdAbsolute, token: 'token-2' })
  const decodeIndex = line.indexOf(`FromBase64String('${cwdB64}')`)
  const setLocationIndex = line.indexOf('Set-Location -LiteralPath $__cwd')
  assert.ok(decodeIndex >= 0)
  assert.ok(setLocationIndex > decodeIndex)
})
