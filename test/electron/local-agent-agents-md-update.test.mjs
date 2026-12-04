import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { agentsMdMarker, buildAgentsMdUpdate } = loadTsModule('src/core/electron/main/local-agent/agents-md-update.ts')

test('identical AGENTS.md needs no update block', () => {
  assert.equal(buildAgentsMdUpdate('a\nb\n', 'a\nb\n').mode, 'none')
})

test('a small rule change becomes a line diff', () => {
  const previous = '# Rules\n- use npm\n- two spaces\n'
  const current = '# Rules\n- use pnpm\n- two spaces\n'
  const update = buildAgentsMdUpdate(previous, current)
  assert.equal(update.mode, 'diff')
  assert.match(update.text, /^--- AGENTS\.md \(previous\)/)
  assert.match(update.text, /^-- use npm$/m)
  assert.match(update.text, /^\+\- use pnpm$/m)
  assert.match(update.text, /^ - two spaces$/m)
})

test('a large rewrite falls back to the full text', () => {
  const previous = Array.from({ length: 200 }, (_, index) => `old rule ${index}`).join('\n')
  const current = Array.from({ length: 200 }, (_, index) => `new rule ${index}`).join('\n')
  const update = buildAgentsMdUpdate(previous, current)
  assert.equal(update.mode, 'full')
  assert.match(update.text, /^Current AGENTS\.md \(full\):/)
  assert.match(update.text, /new rule 199/)
})

test('an emptied or missing AGENTS.md produces a removal update', () => {
  const removed = buildAgentsMdUpdate('old rule\n', '')
  assert.equal(removed.mode, 'full')
  assert.match(removed.text, /empty or was removed/)
})

test('a brand-new AGENTS.md is delivered as full text', () => {
  const added = buildAgentsMdUpdate('', 'fresh rule\n')
  assert.equal(added.mode, 'full')
  assert.match(added.text, /fresh rule/)
})

test('the revision marker is stable and embeddable', () => {
  assert.equal(agentsMdMarker('abc123'), '<!-- agents-md-rev: abc123 -->')
})
