import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildLocalAgentSystemPrompt } = loadTsModule('src/core/electron/main/local-agent/system-prompt.ts')

test('system prompt states the project shell so the model writes the right syntax', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-prompt-'))
  try {
    const native = await buildLocalAgentSystemPrompt(projectPath, undefined, 'pwsh')
    assert.match(native, /run_command executes in PowerShell 7 \(pwsh\)/)
    assert.doesNotMatch(native, /run_command executes in bash inside WSL/)

    const wsl = await buildLocalAgentSystemPrompt(projectPath, undefined, 'bash (WSL)')
    assert.match(wsl, /run_command executes in bash inside WSL/)
    assert.doesNotMatch(wsl, /run_command executes in PowerShell 7 \(pwsh\)/)

    const unknown = await buildLocalAgentSystemPrompt(projectPath)
    assert.doesNotMatch(unknown, /\nShell:\n/)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})

test('system prompt embeds the provided AGENTS.md snapshot and declares update precedence', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-prompt-'))
  try {
    await writeFile(join(projectPath, 'AGENTS.md'), 'DISK RULE', 'utf8')
    const prompt = await buildLocalAgentSystemPrompt(projectPath, undefined, 'pwsh', { agentsMdContent: 'SNAPSHOT RULE' })
    assert.match(prompt, /SNAPSHOT RULE/)
    assert.doesNotMatch(prompt, /DISK RULE/)
    assert.match(prompt, /AGENTS\.md updates:/)
    assert.match(prompt, /latest version wins/)
    // 固定规则在前，AGENTS.md 快照在最后。
    const updatesIndex = prompt.indexOf('AGENTS.md updates:')
    const rulesIndex = prompt.indexOf('Project rules from AGENTS.md')
    assert.ok(updatesIndex >= 0 && rulesIndex > updatesIndex)

    const missing = await buildLocalAgentSystemPrompt(projectPath, undefined, 'pwsh', { agentsMdContent: null })
    assert.doesNotMatch(missing, /DISK RULE/)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})

test('system prompt states how to handle external file changes under concurrent runs', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-prompt-'))
  try {
    const prompt = await buildLocalAgentSystemPrompt(projectPath, undefined, 'pwsh')
    assert.match(prompt, /Concurrent runs and file conflicts:/)
    assert.match(prompt, /there are no locks/i)
    assert.match(prompt, /outside the region this task edits and your edit still applies cleanly/)
    assert.match(prompt, /leave the external change untouched/)
    assert.match(prompt, /call ask_user/)
    assert.match(prompt, /If the same file conflicts again/)
    assert.match(prompt, /Mid-run, use ask_user when a write conflict/)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})
