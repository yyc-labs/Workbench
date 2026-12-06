import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { planPromptDispatch } = loadTsModule('src/core/electron/main/local-agent/prompt-dispatch.ts')

function lockedSnapshot({ initial = 'A', systemPrompt = 'frozen-sys', toolsJson = '[{"type":"function","function":{"name":"read_file"}}]' } = {}) {
  return {
    version: 3,
    agentsMdInitialContent: initial,
    agentsMdInitialHash: `h(${initial})`,
    locked: { groupKey: 'g1', systemPrompt, toolsJson, toolsHash: 't1', projectContext: 'frozen-ctx', supportsVision: true, browserEnabled: true, allowSubagent: true, createdAt: 1 },
  }
}

function input(overrides) {
  return {
    snapshot: null,
    currentContent: 'A',
    currentHash: 'h(A)',
    baselineHash: 'h(A)',
    baselineContent: 'A',
    markerPresent: false,
    ...overrides,
  }
}

test('a new thread rebuilds from the current rules without an update block', () => {
  const decision = planPromptDispatch(input())
  assert.equal(decision.mode, 'rebuild')
  assert.equal(decision.reason, 'new-thread')
  assert.equal(decision.agentsMdInitialContent, 'A')
  assert.equal(decision.updateBlock, undefined)
  assert.deepEqual(decision.delivered, { hash: 'h(A)' })
})

test('a locked snapshot is reused byte for byte', () => {
  const decision = planPromptDispatch(input({ snapshot: lockedSnapshot() }))
  assert.equal(decision.mode, 'reuse')
  assert.equal(decision.reason, 'reuse')
  assert.equal(decision.systemPrompt, 'frozen-sys')
  assert.equal(decision.toolsJson, '[{"type":"function","function":{"name":"read_file"}}]')
  // 项目上下文跟 system / tools 一起复用；它不进 system，但必须与快照一字不差。
  assert.equal(decision.projectContext, 'frozen-ctx')
  assert.equal(decision.updateBlock, undefined)
})

test('legacy snapshots rebuild once and keep the thread initial AGENTS snapshot', () => {
  const legacy = { version: 3, agentsMdInitialContent: 'A', agentsMdInitialHash: 'h(A)', locked: null }
  const decision = planPromptDispatch(input({ snapshot: legacy, currentContent: 'C', currentHash: 'h(C)', baselineHash: 'h(A)', baselineContent: 'A' }))
  assert.equal(decision.mode, 'rebuild')
  assert.equal(decision.reason, 'migrated')
  assert.equal(decision.agentsMdInitialContent, 'A')
  assert.ok(decision.updateBlock?.includes('<!-- agents-md-rev: h(C) -->'))
  assert.ok(decision.updateBlock?.includes('C'))
})

test('a lost marker after compression re-injects the full current rules', () => {
  const decision = planPromptDispatch(
    input({
      snapshot: lockedSnapshot(),
      currentContent: 'B',
      currentHash: 'h(B)',
      baselineHash: 'h(B)',
      baselineContent: 'B',
      markerPresent: false,
    }),
  )
  assert.ok(decision.updateBlock?.includes('condensed away'))
  assert.ok(decision.updateBlock?.includes('<!-- agents-md-rev: h(B) -->'))
  assert.ok(decision.updateBlock?.includes('B'))
  assert.deepEqual(decision.delivered, { hash: 'h(B)', content: 'B' })
})

test('an existing marker avoids duplicate injection', () => {
  const decision = planPromptDispatch(
    input({
      snapshot: lockedSnapshot(),
      currentContent: 'B',
      currentHash: 'h(B)',
      baselineHash: 'h(B)',
      baselineContent: 'B',
      markerPresent: true,
    }),
  )
  assert.equal(decision.updateBlock, undefined)
  assert.deepEqual(decision.delivered, { hash: 'h(B)' })
})
