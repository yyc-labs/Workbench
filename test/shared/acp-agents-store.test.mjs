import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { CustomAcpAgentsStore } = loadTsModule('src/core/electron/main/agent-runtime/custom-agents-store.ts')

function tempFile() {
  return join(mkdtempSync(join(tmpdir(), 'acp-agents-store-')), 'agent_servers.json')
}

test('seeds agent_servers.json from legacy config once', () => {
  const filePath = tempFile()
  const store = new CustomAcpAgentsStore({
    filePath,
    legacyAgents: () => [{ id: 'qoder-cli-cn', label: 'Qoder CLI CN', command: 'qodercn', args: ['--acp'] }],
    watch: false,
  })
  assert.deepEqual(store.init(), { migrated: true })
  assert.equal(existsSync(filePath), true)
  assert.deepEqual(store.snapshot().agents, [{ id: 'qoder-cli-cn', label: 'Qoder CLI CN', command: 'qodercn', args: ['--acp'] }])
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(raw.agent_servers['Qoder CLI CN'].command, 'qodercn')
  store.dispose()
})

test('reads Zed agent_servers and preserves hand-written fields when saving', () => {
  const filePath = tempFile()
  writeFileSync(
    filePath,
    JSON.stringify(
      {
        cli_default_open_behavior: 'existing_window',
        agent_servers: {
          'CodeBuddy Code': {
            favorite_config_option_values: { model: ['hy4flash-free'] },
            default_config_options: { model: 'hy4flash-free', mode: 'auto' },
            type: 'custom',
            command: 'codebuddy',
            args: ['--acp'],
            env: {},
          },
          'Qoder CLI CN': {
            default_config_options: { mode: 'auto' },
            type: 'custom',
            command: '~\\AppData\\Local\\nvm\\v25.8.2\\qodercli.cmd',
            args: ['--acp'],
          },
        },
      },
      null,
      2,
    ),
  )
  const store = new CustomAcpAgentsStore({ filePath, watch: false })
  store.init()
  const agents = store.snapshot().agents
  assert.deepEqual(
    agents.map((agent) => `${agent.id}:${agent.defaultModeId ?? ''}`),
    ['codebuddy-code:auto', 'qoder-cli-cn:auto'],
  )

  // 改名 + 停用：按写入的 id 匹配旧条目，未知字段（favorite_config_option_values）不丢。
  store.save([{ ...agents[0], label: 'CodeBuddy', disabled: true }, agents[1]])
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(raw.cli_default_open_behavior, 'existing_window')
  assert.equal(raw.agent_servers.CodeBuddy.id, 'codebuddy-code')
  assert.equal(raw.agent_servers.CodeBuddy.disabled, true)
  assert.equal(raw.agent_servers.CodeBuddy.default_config_options.mode, 'auto')
  assert.equal(raw.agent_servers.CodeBuddy.default_config_options.model, 'hy4flash-free')
  assert.deepEqual(raw.agent_servers.CodeBuddy.favorite_config_option_values, { model: ['hy4flash-free'] })
  assert.equal(raw.agent_servers['Qoder CLI CN'].command, '~\\AppData\\Local\\nvm\\v25.8.2\\qodercli.cmd')
  store.dispose()
})

test('writes builtin agents into agent_servers.json and keeps their mode global', () => {
  const filePath = tempFile()
  const store = new CustomAcpAgentsStore({
    filePath,
    builtinAgents: () => [{ agentId: 'qodercn', label: 'Qoder CN', command: 'qodercn', args: ['--acp'], defaultModeId: 'auto' }],
    watch: false,
  })
  store.init()
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(raw.agent_servers['Qoder CN'].id, 'qodercn')
  assert.equal(raw.agent_servers['Qoder CN'].type, 'builtin')
  assert.equal(raw.agent_servers['Qoder CN'].command, 'qodercn')
  assert.equal(raw.agent_servers['Qoder CN'].default_config_options.mode, 'auto')
  // 内置条目不进自定义列表（设置页只编辑自定义），但默认模式能全局读到。
  assert.deepEqual(store.snapshot().agents, [])
  assert.equal(store.builtinDefaultMode('qodercn'), 'auto')

  // 用户切换模式：写回文件，command 仍以代码定义为准。
  store.setDefaultMode('qodercn', 'ask')
  const next = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(next.agent_servers['Qoder CN'].default_config_options.mode, 'ask')
  assert.equal(next.agent_servers['Qoder CN'].command, 'qodercn')
  assert.equal(store.builtinDefaultMode('qodercn'), 'ask')
  store.dispose()
})

test('custom agent mode changes write default_config_options.mode back to the file', () => {
  const filePath = tempFile()
  writeFileSync(filePath, JSON.stringify({ agent_servers: { Mine: { id: 'mine', command: 'mine' } } }))
  const store = new CustomAcpAgentsStore({ filePath, watch: false })
  store.init()
  store.setDefaultMode('mine', 'auto')
  const raw = JSON.parse(readFileSync(filePath, 'utf8'))
  assert.equal(raw.agent_servers.Mine.default_config_options.mode, 'auto')
  assert.equal(store.snapshot().agents[0].defaultModeId, 'auto')
  store.dispose()
})

test('reloads external edits and keeps the last good config on broken JSON', () => {
  const filePath = tempFile()
  writeFileSync(filePath, JSON.stringify({ agent_servers: { Mine: { command: 'mine' } } }))
  const changes = []
  const store = new CustomAcpAgentsStore({ filePath, watch: false, onChanged: (origin) => changes.push(origin) })
  store.init()

  writeFileSync(filePath, JSON.stringify({ agent_servers: { Mine: { command: 'mine', args: ['--acp'] } } }))
  assert.equal(store.reloadFromDisk(), true)
  assert.deepEqual(store.snapshot().agents[0].args, ['--acp'])
  assert.deepEqual(changes, ['external'])

  writeFileSync(filePath, '{ "agent_servers": ')
  assert.equal(store.reloadFromDisk(), false)
  assert.deepEqual(store.snapshot().agents[0].args, ['--acp'])
  assert.deepEqual(changes, ['external'])
  store.dispose()
})

test('rejects unusable saves instead of silently clearing the file', () => {
  const filePath = tempFile()
  const store = new CustomAcpAgentsStore({ filePath, watch: false })
  store.init()
  assert.throws(() => store.save([{ id: 'broken', label: '', command: '' }]), /No usable ACP agent/)
  store.dispose()
})
