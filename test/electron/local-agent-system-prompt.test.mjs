import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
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
