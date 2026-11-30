import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { evaluateSkillState, assertInstallAllowed, assertUpdateAllowed, SkillStateRejectedError, parseSkillLedger, compareVersions } = loadTsModule('src/core/application/skill/installer-state.ts')

const manifestEntry = { id: 'demo', version: '2.0.0', summary: { zh: 'a', en: 'b' }, entry: 'demo/SKILL.md', files: ['demo/SKILL.md'], agents: ['claude'] }
const cleanLedger = (version = '2.0.0') => ({ skillId: 'demo', version, appId: 'app', state: 'installed', installedAt: '', updatedAt: '', files: [{ path: 'SKILL.md', sha256: 'x', bytes: 1 }], retained: [] })
const clean = { changed: [], missing: [], extra: [] }

test('state machine: all eight states evaluate from inputs', () => {
  assert.equal(evaluateSkillState({ manifestEntry, ledger: null, directoryExists: false, comparison: null }).state, 'not_installed')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: null, directoryExists: true, comparison: null }).state, 'foreign')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger(), directoryExists: true, comparison: clean }).state, 'installed')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger('1.0.0'), directoryExists: true, comparison: clean }).state, 'outdated')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger('3.0.0'), directoryExists: true, comparison: clean }).state, 'newer')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger(), directoryExists: true, comparison: { changed: ['SKILL.md'], missing: [], extra: [] } }).state, 'modified')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger(), directoryExists: true, comparison: { changed: [], missing: ['SKILL.md'], extra: [] } }).state, 'modified')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger(), directoryExists: true, comparison: { changed: [], missing: [], extra: ['x.md'] } }).state, 'modified')
  assert.equal(evaluateSkillState({ manifestEntry, ledger: { ...cleanLedger(), state: 'partial_uninstall', retained: ['SKILL.md'] }, directoryExists: true, comparison: null }).state, 'partial_uninstall')
  assert.equal(evaluateSkillState({ manifestEntry: null, ledger: cleanLedger(), directoryExists: true, comparison: null }).state, 'orphaned')
})

test('modified outranks outdated (dirty install must not be silently overwritten)', () => {
  assert.equal(evaluateSkillState({ manifestEntry, ledger: cleanLedger('1.0.0'), directoryExists: true, comparison: { changed: ['SKILL.md'], missing: [], extra: [] } }).state, 'modified')
})

test('install gate: only installed/not_installed pass; installed means noop upstream', () => {
  assertInstallAllowed('not_installed', 'demo')
  assert.throws(() => assertInstallAllowed('outdated', 'demo'), SkillStateRejectedError)
  assert.throws(() => assertInstallAllowed('foreign', 'demo'), SkillStateRejectedError)
  assert.throws(() => assertInstallAllowed('partial_uninstall', 'demo'), /skill cleanup/)
})

test('update gate: outdated ok, installed noop, newer never, modified needs force', () => {
  assertUpdateAllowed('outdated', 'demo', false)
  assertUpdateAllowed('installed', 'demo', false)
  assert.throws(() => assertUpdateAllowed('newer', 'demo', true), /no automatic downgrade/)
  assert.throws(() => assertUpdateAllowed('modified', 'demo', false), /--force/)
  assertUpdateAllowed('modified', 'demo', true)
})

test('ledger parsing: malformed input rejected, partial state kept', () => {
  assert.equal(parseSkillLedger('nope'), null)
  assert.equal(parseSkillLedger('{"skillId":"a"}'), null)
  const ledger = parseSkillLedger(JSON.stringify({ ...cleanLedger(), state: 'partial_uninstall', retained: ['b.md'] }))
  assert.equal(ledger.state, 'partial_uninstall')
  assert.deepEqual(ledger.retained, ['b.md'])
})

test('compareVersions pads missing segments', () => {
  assert.equal(compareVersions('1.2', '1.2.0'), 0)
  assert.equal(compareVersions('1.2.1', '1.2'), 1)
})
