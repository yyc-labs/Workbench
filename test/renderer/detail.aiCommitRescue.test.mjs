import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { formatCandidateMessage, parseAiCommitMessageCandidates, MAX_RESCUE_CANDIDATES } = loadTsModule('src/core/renderer/pages/detail/detail.aiCommitRescue.ts')

const SINGLE_MODE = [
  '[10:00:01] [auto-commit] stage: AI message generation',
  '[10:00:02] [auto-commit] Commit message:',
  '  feat: add batch stage ipc',
  '  - chunk paths by argv budget',
  '  - keep per-file fallback on batch failure',
  '[10:00:03] [auto-commit] git commit -F msg.txt',
  '[10:00:04] error: git commit failed: pre-commit hook exited with 1',
].join('\n')

const SPLIT_MODE = [
  '[split-apply] stage: apply split plan',
  '[split-apply] batch 1/2: a1b2c3',
  '[split-apply] commit message: fix: repair snapshot dedupe',
  '  - reset generation on mutation',
  '  - add regression test',
  '[split-apply] batch 2/2: d4e5f6',
  '[split-apply] commit message: docs: note snapshot tiers',
  '  - describe light vs full',
  'git : fatal: Unable to create index.lock: File exists',
].join('\n')

test('single mode: parses title and bullets, stops at next step marker', () => {
  const candidates = parseAiCommitMessageCandidates(SINGLE_MODE)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].title, 'feat: add batch stage ipc')
  assert.deepEqual(candidates[0].bullets, ['- chunk paths by argv budget', '- keep per-file fallback on batch failure'])
  assert.equal(candidates[0].batchLabel, null)
  assert.equal(formatCandidateMessage(candidates[0]), 'feat: add batch stage ipc\n- chunk paths by argv budget\n- keep per-file fallback on batch failure')
})

test('split mode: one candidate per batch with batch label', () => {
  const candidates = parseAiCommitMessageCandidates(SPLIT_MODE)
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].batchLabel, 'batch 1/2: a1b2c3')
  assert.equal(candidates[0].title, 'fix: repair snapshot dedupe')
  assert.deepEqual(candidates[0].bullets, ['- reset generation on mutation', '- add regression test'])
  assert.equal(candidates[1].batchLabel, 'batch 2/2: d4e5f6')
  assert.equal(candidates[1].title, 'docs: note snapshot tiers')
})

test('ANSI codes are stripped before parsing', () => {
  const ansi = SINGLE_MODE.replace('Commit message:', 'Commit message:\u001b[32m').replace('feat: add batch stage ipc', '\u001b[36mfeat: add batch stage ipc\u001b[0m')
  const candidates = parseAiCommitMessageCandidates(ansi)
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].title, 'feat: add batch stage ipc')
})

test('dedupes identical messages and keeps stable ids', () => {
  const repeated = `${SINGLE_MODE}\n${SINGLE_MODE}`
  const candidates = parseAiCommitMessageCandidates(repeated)
  assert.equal(candidates.length, 1)
  assert.deepEqual(
    candidates.map((c) => c.id),
    ['candidate-0'],
  )
})

test('unparseable output yields no candidates', () => {
  assert.deepEqual(parseAiCommitMessageCandidates('[AI Commit] finished with code 1\nprocess error: spawn failed'), [])
  assert.deepEqual(parseAiCommitMessageCandidates(''), [])
})

test('candidate list is capped', () => {
  const many = Array.from({ length: MAX_RESCUE_CANDIDATES + 5 }, (_, i) => [`[split-apply] commit message: feat: change ${i}`, '  - bullet']).join('\n')
  assert.equal(parseAiCommitMessageCandidates(many).length, MAX_RESCUE_CANDIDATES)
})
