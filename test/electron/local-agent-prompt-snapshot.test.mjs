import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { lockPromptSnapshot, normalizePromptSnapshot } = loadTsModule('src/core/electron/main/local-agent/prompt-snapshot.ts')

const LOCKED = {
  groupKey: JSON.stringify({ v: 2, shell: 'pwsh', vision: true, browser: true }),
  systemPrompt: 'sys',
  toolsJson: '[{"type":"function"}]',
  toolsHash: 'hash',
  shellLabel: 'pwsh',
  supportsVision: true,
  browserEnabled: true,
  allowSubagent: true,
  createdAt: 1,
}

test('v3 snapshots keep the locked prefix and initial AGENTS baseline', () => {
  const snapshot = normalizePromptSnapshot({ version: 3, agentsMdInitialContent: 'A', agentsMdInitialHash: 'hash-a', locked: LOCKED })
  assert.equal(snapshot.version, 3)
  assert.equal(snapshot.agentsMdInitialContent, 'A')
  assert.equal(snapshot.locked.systemPrompt, 'sys')
  assert.equal(snapshot.locked.toolsJson, '[{"type":"function"}]')
})

test('legacy v2 and v1 snapshots upgrade without a locked prefix', () => {
  const v2 = normalizePromptSnapshot({
    version: 2,
    agentsMdInitialContent: 'A',
    agentsMdInitialHash: 'hash-a',
    variants: { [LOCKED.groupKey]: { systemPrompt: 'old', toolsHash: '', createdAt: 1 } },
  })
  assert.equal(v2.version, 3)
  assert.equal(v2.locked, null)
  assert.equal(v2.agentsMdInitialContent, 'A')

  const v1 = normalizePromptSnapshot({ systemPrompt: 'old', capabilityKey: LOCKED.groupKey, agentsMdInitialContent: 'B', agentsMdInitialHash: 'hash-b' })
  assert.equal(v1.version, 3)
  assert.equal(v1.locked, null)
  assert.equal(v1.agentsMdInitialContent, 'B')
})

test('malformed snapshots are ignored', () => {
  assert.equal(normalizePromptSnapshot(null), null)
  assert.equal(normalizePromptSnapshot({}), null)
  assert.equal(normalizePromptSnapshot({ version: 3, agentsMdInitialContent: 'A' }), null)
})

test('locking preserves the existing thread initial AGENTS snapshot', () => {
  const legacy = normalizePromptSnapshot({ version: 3, agentsMdInitialContent: 'A', agentsMdInitialHash: 'hash-a', locked: null })
  const locked = lockPromptSnapshot(legacy, { initialContent: 'CURRENT', initialHash: 'current', locked: LOCKED })
  assert.equal(locked.agentsMdInitialContent, 'A')
  assert.equal(locked.agentsMdInitialHash, 'hash-a')
  assert.equal(locked.locked.systemPrompt, 'sys')

  const fresh = lockPromptSnapshot(null, { initialContent: 'CURRENT', initialHash: 'current', locked: LOCKED })
  assert.equal(fresh.agentsMdInitialContent, 'CURRENT')
  assert.equal(fresh.agentsMdInitialHash, 'current')
})
