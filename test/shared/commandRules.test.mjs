import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { findProjectCommandRule, hasMultipleCommandSegments, isValidCommandRulePattern, normalizeCommandRules, suggestCommandRulePattern, MAX_PROJECT_COMMAND_RULES } = loadTsModule('src/core/shared/localAgent/commandRules.ts')
const { resolveCommandDecision, classifyAgentCommand } = loadTsModule('src/core/shared/localAgent/commandPolicy.ts')

function rule(pattern, level = 'dangerous') {
  return { pattern, level, sample: '', createdAt: 1 }
}

test('suggested rules pin the target arguments instead of the command prefix', () => {
  const pattern = suggestCommandRulePattern('rm -rf tmps/out-dbg')
  assert.match(pattern, /tmps\/out-dbg/, 'the delete target belongs to the rule')
  assert.match(pattern, /\$$/, 'the rule is anchored to the whole command')
  const rule = new RegExp(pattern, 'i')
  assert.ok(rule.test('rm -rf tmps/out-dbg'))
  assert.ok(rule.test('rm -r -f tmps/out-dbg'), 'the same target under different flags is the same rule')
  assert.ok(rule.test('rm --force tmps/out-dbg'))
  assert.ok(!rule.test('rm -rf tmps/out-mem'), 'another path asks again')
  assert.ok(!rule.test('rm -rf src'), 'another path asks again')
  assert.ok(!rule.test('rm -rf tmps/out-dbg/extra'), 'another path asks again')
  assert.ok(!rule.test('rm -rf tmps/out-dbg; rm -rf /'), 'a chain never rides along')
  assert.ok(!rule.test('rm -rf /'))

  const push = new RegExp(suggestCommandRulePattern('git push --force origin main'), 'i')
  assert.ok(push.test('git push --force origin main'))
  assert.ok(!push.test('git push --force origin dev'), 'another branch is another rule')
})

test('chained commands and root targets never produce a rule', () => {
  assert.equal(suggestCommandRulePattern('rm -rf tmps/out-dbg; npx biome format --write src/a.ts'), '')
  assert.equal(suggestCommandRulePattern('npm run format && rm -rf tmps/out'), '')
  for (const command of ['rm -rf /', 'rm -rf /*', 'rm -rf C:\\', 'rm -rf ~', 'rm -rf ~/*', 'rm -rf .', 'rm -rf ..', 'rm -rf *', 'rm -rf /etc', 'rm -rf C:\\Windows', '   ']) {
    assert.equal(suggestCommandRulePattern(command), '', command)
  }
  assert.equal(hasMultipleCommandSegments('rm -rf a; rm -rf b'), true)
  assert.equal(hasMultipleCommandSegments('rm -rf a && rm -rf b'), true)
  assert.equal(hasMultipleCommandSegments('rm -rf a'), false)
})

test('chained commands never match project rules, even with legacy prefix patterns', () => {
  const legacy = [rule('^rm\\s+-rf\\b')]
  assert.ok(findProjectCommandRule('rm -rf tmps/out', legacy, 'dangerous'))
  assert.equal(findProjectCommandRule('rm -rf tmps/out; rm -rf src', legacy, 'dangerous'), null)
  assert.equal(findProjectCommandRule('rm -rf tmps/out && rm -rf src', legacy, 'dangerous'), null)
  assert.equal(findProjectCommandRule('rm -rf "unclosed', legacy, 'dangerous'), null, 'unparsed commands never match')
})

test('patterns are validated: compile, carry a signature, and be whole-command anchored', () => {
  assert.equal(isValidCommandRulePattern('^rm\\b(?:\\s+-{1,2}[A-Za-z][\\w\\-.=/@:]*)*(?:\\s+tmps/out-dbg)$'), true)
  assert.equal(isValidCommandRulePattern('^rm\\s+-rf\\b'), false, 'prefix patterns are not anchored to the whole command')
  for (const pattern of ['', '   ', '(', '.*', '^$', '[', '*']) {
    assert.equal(isValidCommandRulePattern(pattern), false, `${pattern} must be rejected`)
  }
})

test('rule lists are normalized: invalid entries dropped, duplicates collapsed, capped', () => {
  const normalized = normalizeCommandRules([rule('^rm\\b(?:\\s+-\\w+)*\\s+out$'), rule('^RM\\b(?:\\s+-\\w+)*\\s+out$'), rule('^rm\\s+-rf\\b'), rule('('), { pattern: '^git\\s+push\\b$', level: 'critical', sample: 42 }, null, 'nope'])
  assert.equal(normalized.length, 2)
  assert.equal(normalized[0].pattern, '^rm\\b(?:\\s+-\\w+)*\\s+out$', 'first occurrence wins')
  assert.equal(normalized[1].level, 'dangerous', 'critical is never accepted as a rule level')
  assert.equal(normalized[1].sample, '')
  const many = normalizeCommandRules(Array.from({ length: MAX_PROJECT_COMMAND_RULES + 5 }, (_, index) => rule(`^cmd-${index}$`)))
  assert.equal(many.length, MAX_PROJECT_COMMAND_RULES)
})

test('a rule only covers levels it was recorded for', () => {
  assert.ok(findProjectCommandRule('rm -rf tmps/x', [rule('^rm\\b', 'dangerous')], 'dangerous'))
  assert.equal(findProjectCommandRule('rm -rf tmps/x', [rule('^rm\\b', 'mutating')], 'dangerous'), null, 'mutating rule cannot lift a dangerous command')
  assert.equal(findProjectCommandRule('sudo rm -rf /', [rule('^sudo\\b', 'dangerous')], 'critical'), null, 'critical is never covered')
})

test('project rules lift dangerous commands to auto only when they parse and no deny rule hits', () => {
  const rules = [rule('^rm\\s+-rf\\b')]
  const dangerous = resolveCommandDecision({ command: 'rm -rf tmps/out', policy: 'auto', projectRules: rules })
  assert.equal(dangerous.level, 'dangerous')
  assert.equal(dangerous.decision, 'auto')
  assert.match(dangerous.reason, /project-rule/)

  const noRule = resolveCommandDecision({ command: 'rm -rf tmps/out', policy: 'auto' })
  assert.equal(noRule.decision, 'ask')

  const denied = resolveCommandDecision({ command: 'rm -rf tmps/out', policy: 'auto', projectRules: rules, denyPatterns: ['tmps'] })
  assert.equal(denied.decision, 'ask', 'deny rules still win over project rules')

  const unparsed = resolveCommandDecision({ command: 'rm -rf $(cat list.txt)', policy: 'auto', projectRules: [rule('^rm\\b')] })
  assert.equal(unparsed.decision, 'ask', 'unparseable commands never auto-run')

  const askPolicy = resolveCommandDecision({ command: 'rm -rf tmps/out', policy: 'ask', projectRules: rules })
  assert.equal(askPolicy.decision, 'ask', 'ask policy means every command is asked')
})

test('project rules never make critical commands runnable', () => {
  const decision = resolveCommandDecision({ command: 'sudo rm -rf /', policy: 'auto', projectRules: [rule('^sudo\\b')] })
  assert.equal(classifyAgentCommand('sudo rm -rf /').level, 'critical')
  assert.equal(decision.decision, 'block')
})
