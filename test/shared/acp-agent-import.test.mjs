import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { acpAgentIdFor, mergeAcpAgents, parseAcpAgentsJson } = loadTsModule('src/core/renderer/pages/settings/acpAgentImport.ts')

test('parses Zed agent_servers entries, including default_config_options.mode', () => {
  const result = parseAcpAgentsJson(
    JSON.stringify({
      agent_servers: {
        'CodeBuddy Code': { type: 'custom', command: 'codebuddy', args: ['--acp'], env: {}, default_config_options: { mode: 'auto' } },
        'Qoder CLI CN': { type: 'custom', command: '~/AppData/Local/qodercn.exe', args: ['--acp'] },
      },
    }),
    ['qodercn', 'codebuddy'],
  )

  assert.equal(result.ok, true)
  assert.deepEqual(result.agents, [
    { id: 'codebuddy-code', label: 'CodeBuddy Code', command: 'codebuddy', args: ['--acp'], defaultModeId: 'auto' },
    { id: 'qoder-cli-cn', label: 'Qoder CLI CN', command: '~/AppData/Local/qodercn.exe', args: ['--acp'] },
  ])
})

test('accepts acpAgents objects and plain arrays, deduping generated ids', () => {
  const wrapped = parseAcpAgentsJson(JSON.stringify({ acpAgents: [{ id: 'mine', label: 'Mine', command: 'mine' }] }), [])
  assert.equal(wrapped.ok, true)
  assert.equal(wrapped.agents[0].id, 'mine')

  const plain = parseAcpAgentsJson(
    JSON.stringify([
      { label: 'Same', command: 'a' },
      { label: 'Same', command: 'b' },
    ]),
    [],
  )
  assert.equal(plain.ok, true)
  assert.deepEqual(
    plain.agents.map((agent) => agent.id),
    ['same', 'same-2'],
  )
})

test('reports invalid JSON and unusable payloads', () => {
  assert.deepEqual(parseAcpAgentsJson('{', []), { ok: false, code: 'invalid-json' })
  assert.deepEqual(parseAcpAgentsJson('{"agent_servers":{}}', []), { ok: false, code: 'no-agents' })
  assert.deepEqual(parseAcpAgentsJson('{"agent_servers":{"Broken":{"args":["--acp"]}}}', []), { ok: false, code: 'no-agents' })
})

test('merges imported agents by id and replaces existing entries in place', () => {
  const current = [
    { id: 'a', label: 'A', command: 'a' },
    { id: 'b', label: 'B', command: 'b' },
  ]
  const merged = mergeAcpAgents(current, [
    { id: 'b', label: 'B2', command: 'b2' },
    { id: 'c', label: 'C', command: 'c' },
  ])
  assert.deepEqual(
    merged.map((agent) => `${agent.id}:${agent.label}`),
    ['a:A', 'b:B2', 'c:C'],
  )
})

test('generates ids from labels and avoids reserved or taken ids', () => {
  assert.equal(acpAgentIdFor('My Agent!', []), 'my-agent')
  assert.equal(acpAgentIdFor('Duplicate', ['duplicate']), 'duplicate-2')
  assert.equal(acpAgentIdFor('测试 Agent', []), 'agent')
})
