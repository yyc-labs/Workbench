import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildProfileCommandLine, quotePowerShellShellArg, quoteWindowsShellArg } = loadTsModule('src/core/electron/main/ai-environment/runtime-profile-launch.ts')
const { buildAgentLaunchProfile, builtinAgentLaunchTemplate } = loadTsModule('src/core/shared/agentHistory/agentLaunch.ts')

test('quotePowerShellShellArg produces PowerShell single-quoted literals', () => {
  // 裸 token 也要引起来：PS 会把 [x](y) 解析成类型字面量
  assert.equal(quotePowerShellShellArg('[x](y)'), "'[x](y)'")
  // 内部双引号/反引号/换行在单引号串里全是字面量
  assert.equal(quotePowerShellShellArg('line1\nsay "hi" `ls`'), '\'line1\nsay "hi" `ls`\'')
  // 单引号按 PS 规则双写
  assert.equal(quotePowerShellShellArg("it's ok"), "'it''s ok'")
})

test('quoteWindowsShellArg keeps cmd semantics: bare when safe, double-quoted otherwise', () => {
  assert.equal(quoteWindowsShellArg('--fast'), '--fast')
  assert.equal(quoteWindowsShellArg('C:\\path with space'), '"C:\\path with space"')
})

test('windows native command line keeps a markdown-heavy dispatch prompt in one literal', () => {
  const template = builtinAgentLaunchTemplate('codebuddy')
  const prompt = '实现需求\n\n[.yworkbench/requirements/](.yworkbench/requirements/)\n注意 "引号" 与 `反引号`'
  const profile = buildAgentLaunchProfile(template, { prompt, autoApprove: true }, { id: 'requirement-dispatch', name: 'Requirement Dispatch' })
  const commandLine = buildProfileCommandLine(profile, 'claude', 'C:\\proj', quotePowerShellShellArg)
  assert.equal(commandLine, `codebuddy '-y' '${prompt.replace(/'/g, "''")}'`)
  // 整个 prompt 只落在同一对单引号里，不会被 PS 提前闭合拆成裸 token
  const quoteCount = (commandLine.match(/'/g) ?? []).length
  assert.equal(quoteCount, 4)
})
