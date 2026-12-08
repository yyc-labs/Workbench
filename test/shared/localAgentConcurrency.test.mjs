import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { mapWithConcurrency } = loadTsModule('src/core/electron/main/local-agent/concurrency.ts')
const { isReadOnlyLocalAgentTool } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')

test('mapWithConcurrency keeps input order and respects the limit', async () => {
  let active = 0
  let peak = 0
  const results = await mapWithConcurrency([30, 10, 20, 5], 2, async (delay) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, delay))
    active -= 1
    return delay * 2
  })
  assert.deepEqual(results, [60, 20, 40, 10])
  assert.equal(peak, 2)
})

test('mapWithConcurrency handles empty input', async () => {
  assert.deepEqual(await mapWithConcurrency([], 4, async () => 1), [])
})

test('only read-only tools are eligible for parallel execution', () => {
  for (const name of ['list_files', 'read_file', 'search_text', 'app_git_diff', 'app_read_requirement', 'app_search_transcripts']) {
    assert.equal(isReadOnlyLocalAgentTool(name), true, name)
  }
  for (const name of ['write_file', 'edit_file', 'replace_in_file', 'patch_file', 'run_command', 'unknown_tool']) {
    assert.equal(isReadOnlyLocalAgentTool(name), false, name)
  }
})
