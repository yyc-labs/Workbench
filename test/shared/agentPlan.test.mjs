import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { executeLocalAgentTool } = loadTsModule('src/core/electron/main/local-agent/tools/index.ts')
const { latestLocalAgentPlan } = loadTsModule('src/core/renderer/pages/agent/agent.ui.ts')

function toolContext() {
  return {
    projectPath: '.',
    locale: 'en-US',
    maxFileWriteBytes: 1024,
    commandPolicy: 'ask',
    commandAllowPatterns: [],
    commandDenyPatterns: [],
    exclusions: { directories: [], files: [] },
    signal: new AbortController().signal,
    requestApproval: async () => false,
    askUser: async () => null,
    runCommand: async () => ({ exitCode: 0, stdout: '', stderr: '', truncated: false, timedOut: false, cancelled: false, durationMs: 0 }),
    callAppTool: async () => ({ ok: true, summary: '' }),
  }
}

test('update_plan validates items and echoes the snapshot', async () => {
  const result = await executeLocalAgentTool(
    'update_plan',
    {
      items: [
        { content: 'Read code', status: 'done' },
        { content: 'Edit composer', status: 'in_progress' },
        { content: 'Run tests', status: 'pending' },
      ],
    },
    toolContext(),
  )
  assert.equal(result.ok, true)
  assert.equal(result.data.plan.length, 3)
  assert.match(result.summary, /1\/3 done/)
})

test('update_plan rejects malformed payloads', async () => {
  await assert.rejects(
    () => executeLocalAgentTool('update_plan', {}, toolContext()),
    (error) => error.code === 'INVALID_ARGS',
  )
  await assert.rejects(
    () => executeLocalAgentTool('update_plan', { items: [] }, toolContext()),
    (error) => error.code === 'INVALID_ARGS',
  )
  await assert.rejects(
    () => executeLocalAgentTool('update_plan', { items: [{ content: 'x', status: 'wip' }] }, toolContext()),
    (error) => error.code === 'INVALID_ARGS',
  )
  await assert.rejects(
    () => executeLocalAgentTool('update_plan', { items: [{ status: 'done' }] }, toolContext()),
    (error) => error.code === 'INVALID_ARGS',
  )
})

test('latestLocalAgentPlan picks the newest snapshot only', () => {
  const messages = [
    { id: 'a', role: 'tool', tool: { name: 'update_plan', plan: [{ content: 'one', status: 'pending' }] } },
    { id: 'b', role: 'tool', tool: { name: 'read_file' } },
    {
      id: 'c',
      role: 'tool',
      tool: {
        name: 'update_plan',
        plan: [
          { content: 'one', status: 'done' },
          { content: 'two', status: 'in_progress' },
        ],
      },
    },
    { id: 'd', role: 'assistant' },
  ]
  const plan = latestLocalAgentPlan(messages)
  assert.equal(plan.length, 2)
  assert.equal(plan[1].status, 'in_progress')
  assert.equal(latestLocalAgentPlan([{ id: 'x', role: 'assistant' }]), null)
})
