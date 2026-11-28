import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AGENT_LAUNCH_PROMPT_PLACEHOLDER, AGENT_LAUNCH_SESSION_ID_PLACEHOLDER, BUILTIN_AGENT_LAUNCH_IDS, BUILTIN_AGENT_LAUNCH_TEMPLATES, agentLaunchCli, buildAgentLaunchArgs, buildAgentLaunchProfile, builtinAgentLaunchTemplate, isSafeAgentLaunchSessionId } = loadTsModule('src/core/shared/agentHistory/agentLaunch.ts')

test('launch table: every built-in template injects the prompt exactly once', () => {
  assert.deepEqual(BUILTIN_AGENT_LAUNCH_IDS, ['claude', 'codebuddy', 'codex', 'qodercli', 'qodercli-cn', 'grok', 'opencode'])
  for (const id of BUILTIN_AGENT_LAUNCH_IDS) {
    const template = BUILTIN_AGENT_LAUNCH_TEMPLATES[id]
    assert.ok(template.binary, id + ' needs a command body')
    const hits = template.args.filter((arg) => arg === AGENT_LAUNCH_PROMPT_PLACEHOLDER)
    assert.equal(hits.length, 1, id + ' must place the prompt exactly once')
    for (const arg of template.resumeArgs ?? []) {
      if (arg === AGENT_LAUNCH_SESSION_ID_PLACEHOLDER) continue
      assert.ok(!arg.includes(AGENT_LAUNCH_SESSION_ID_PLACEHOLDER), id + ' placeholder must stand alone')
    }
  }
})

test('launch table: lookup matches id or command body, rejects flag-carrying commands', () => {
  assert.equal(builtinAgentLaunchTemplate('claude').binary, 'claude')
  assert.equal(builtinAgentLaunchTemplate(' Codex ').binary, 'codex')
  assert.equal(builtinAgentLaunchTemplate('opencode').args[0], 'run')
  // 带 flag 的长命令属于自定义配置档，不算内置 agent。
  assert.equal(builtinAgentLaunchTemplate(`claude --settings '{"ultracode": true}'`), undefined)
  assert.equal(builtinAgentLaunchTemplate(''), undefined)
  assert.equal(builtinAgentLaunchTemplate(null), undefined)
})

test('args assembly: auto-approve flags lead, and are skipped unless asked', () => {
  const codex = builtinAgentLaunchTemplate('codex')
  assert.deepEqual(buildAgentLaunchArgs(codex, { prompt: '做 A' }), ['做 A'])
  assert.deepEqual(buildAgentLaunchArgs(codex, { prompt: '做 A', autoApprove: true }), ['--ask-for-approval', 'never', '--sandbox', 'workspace-write', '做 A'])
  // 模板没声明免确认参数时，勾选也只能原样启动（opencode 用 run 子命令）。
  assert.deepEqual(buildAgentLaunchArgs(builtinAgentLaunchTemplate('opencode'), { prompt: '做 A', autoApprove: true }), ['run', '做 A'])
})

test('args assembly: an empty prompt drops the placeholder instead of passing an empty arg', () => {
  const claude = builtinAgentLaunchTemplate('claude')
  assert.deepEqual(buildAgentLaunchArgs(claude, { prompt: '   ' }), [])
  assert.deepEqual(buildAgentLaunchArgs(claude, {}), [])
})

test('args assembly: resume replaces the prompt injection and needs a safe session id', () => {
  const claude = builtinAgentLaunchTemplate('claude')
  assert.deepEqual(buildAgentLaunchArgs(claude, { sessionId: 'b89e5d44-a751', prompt: '不该出现' }), ['--resume', 'b89e5d44-a751'])
  // codex 用子命令续聊。
  assert.deepEqual(buildAgentLaunchArgs(builtinAgentLaunchTemplate('codex'), { sessionId: 'cx-1' }), ['resume', 'cx-1'])
  // 非法会话 id 不参与注入（回落提示词分支），且白名单自己也要拦得住。
  assert.equal(isSafeAgentLaunchSessionId('abc; rm -rf /'), false)
  assert.equal(isSafeAgentLaunchSessionId('abc_123.X'), true)
  assert.deepEqual([...buildAgentLaunchArgs(claude, { sessionId: 'abc; rm -rf /', prompt: '回退' })], ['回退'])
})

test('profile shape: only the three built-in CLIs get the cli field back', () => {
  assert.equal(agentLaunchCli(builtinAgentLaunchTemplate('claude')), 'claude')
  assert.equal(agentLaunchCli(builtinAgentLaunchTemplate('codex')), 'codex')
  assert.equal(agentLaunchCli(builtinAgentLaunchTemplate('codebuddy')), 'codebuddy')
  assert.equal(agentLaunchCli(builtinAgentLaunchTemplate('grok')), undefined)
  assert.equal(agentLaunchCli({ binary: 'C:\\bin\\my-cli.exe', args: [AGENT_LAUNCH_PROMPT_PLACEHOLDER] }), undefined)

  const profile = buildAgentLaunchProfile(builtinAgentLaunchTemplate('grok'), { prompt: '开工', autoApprove: true }, { id: 'agent-history-handoff-grok', name: 'Grok CLI Handoff' })
  assert.equal(profile.command, 'grok')
  assert.equal(profile.cli, undefined)
  assert.deepEqual(profile.args, ['--always-approve', '开工'])
  assert.equal(profile.passProjectPath, false)
  assert.deepEqual(profile.env, {})
  assert.equal(profile.id, 'agent-history-handoff-grok')
})
