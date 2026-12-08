import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { buildLocalAgentProjectContext, buildLocalAgentSystemPrompt } = loadTsModule('src/core/electron/main/local-agent/system-prompt.ts')

test('project context states the shell so the model writes the right syntax', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-shell-'))
  try {
    const native = await buildLocalAgentProjectContext(projectPath, null, 'pwsh')
    assert.match(native, /run_command executes in PowerShell 7 \(pwsh\)/)
    assert.doesNotMatch(native, /run_command executes in bash inside WSL/)

    const wsl = await buildLocalAgentProjectContext(projectPath, null, 'bash (WSL)')
    assert.match(wsl, /run_command executes in bash inside WSL/)
    assert.doesNotMatch(wsl, /run_command executes in PowerShell 7 \(pwsh\)/)

    const unknown = await buildLocalAgentProjectContext(projectPath, null)
    assert.doesNotMatch(unknown, /\nShell:\n/)

    // system 必须与 shell 无关：换 shell 不改变 system 前缀，否则连坐 tools 缓存。
    const system = await buildLocalAgentSystemPrompt()
    assert.doesNotMatch(system, /\nShell:\n/)
    assert.doesNotMatch(system, /PowerShell 7|bash inside WSL/)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})

test('the AGENTS.md snapshot lives in the project context, not in the system prompt', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-prompt-'))
  try {
    await writeFile(join(projectPath, 'AGENTS.md'), 'DISK RULE', 'utf8')
    // 显式传快照：用线程初始内容，不读盘。
    const context = await buildLocalAgentProjectContext(projectPath, 'SNAPSHOT RULE')
    assert.match(context, /SNAPSHOT RULE/)
    assert.doesNotMatch(context, /DISK RULE/)
    assert.match(context, /Project rules from AGENTS\.md \(follow them\):/)

    // 不传 → 读盘（无快照可用的兜底）。
    assert.match(await buildLocalAgentProjectContext(projectPath), /DISK RULE/)
    // 明确没规则 → 连小标题都不出。
    assert.doesNotMatch(await buildLocalAgentProjectContext(projectPath, null), /Project rules from AGENTS\.md/)

    // 更新语义也在上下文里，紧贴规则本体前面。
    assert.match(context, /AGENTS\.md updates:/)
    assert.match(context, /latest version wins/)

    // system prompt 里既没有规则本体，也没有更新语义。
    const system = await buildLocalAgentSystemPrompt()
    assert.doesNotMatch(system, /SNAPSHOT RULE|DISK RULE/)
    assert.doesNotMatch(system, /Project rules from AGENTS\.md/)
    assert.doesNotMatch(system, /AGENTS\.md updates:/)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})

test('system prompt carries no project-specific value', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-prompt-'))
  try {
    await writeFile(join(projectPath, 'AGENTS.md'), 'PROJECT RULE', 'utf8')
    const prompt = await buildLocalAgentSystemPrompt()
    // 项目根 / 项目记忆 / AGENTS.md 规则都不许进 system：system 一定在 tools 之前，进去就连坐工具定义。
    assert.doesNotMatch(prompt, /This project:/)
    assert.equal(prompt.split(projectPath).length - 1, 0)
    assert.doesNotMatch(prompt, /project memory index/)
    assert.doesNotMatch(prompt, /Project rules from AGENTS\.md/)
    assert.doesNotMatch(prompt, /PROJECT RULE/)
    // 记忆的路径与索引也不在 system（它们会随数据和项目变）。
    assert.doesNotMatch(prompt, /User memory \(all projects\):/)
    assert.doesNotMatch(prompt, /user memory index/)
    assert.doesNotMatch(prompt, /\.yworkbench/)
    // Shell 也不在 system：它随项目变（pwsh / WSL bash），放进项目上下文。
    assert.doesNotMatch(prompt, /\nShell:\n/)
    const at = (needle) => prompt.indexOf(needle)
    assert.ok(at('You are the built-in coding agent') < at('\nExecution:\n'))
    assert.ok(at('\nExecution:\n') < at('Memory (durable notes'))
    // 恒定规则之后就是结尾：system 里没有任何随项目/数据变化的内容。
    assert.ok(prompt.trimEnd().endsWith('Do not quote memory lines back to the user unless they ask.'))
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})

test('project context message carries the root, the memory index and the rules', async () => {
  const projectPath = await mkdtemp(join(tmpdir(), 'agent-prompt-'))
  try {
    const context = await buildLocalAgentProjectContext(projectPath, 'RULE TEXT', 'pwsh')
    const at = (needle) => context.indexOf(needle)
    assert.match(context, /^\[App note\] Fixed project context/)
    assert.ok(at('This project:') < at('- Project memory: '))
    assert.ok(at('- Project memory: ') < at('project memory index'))
    assert.ok(at('project memory index') < at('- User memory (all projects): '))
    assert.ok(at('- User memory (all projects): ') < at('user memory index'))
    assert.ok(at('user memory index') < at('- Workspace root: '))
    // Shell 夹在项目根与 AGENTS 更新之间。
    assert.ok(at('- Workspace root: ') < at('\nShell:\n'))
    assert.ok(at('\nShell:\n') < at('AGENTS.md updates:'))
    // 更新语义 + 规则块排在最后：项目根之后。
    assert.ok(at('AGENTS.md updates:') < at('Project rules from AGENTS.md'))
    assert.match(context, /RULE TEXT/)
    // 项目路径出现两次：项目记忆文件 + 项目根。
    assert.equal(context.split(projectPath).length - 1, 2)
  } finally {
    await rm(projectPath, { recursive: true, force: true })
  }
})

test('system prompt states how to handle external file changes under concurrent runs', async () => {
  const prompt = await buildLocalAgentSystemPrompt()
  assert.match(prompt, /Safety:/)
  assert.match(prompt, /Preserve external changes/)
  assert.match(prompt, /never overwrite conflicting edits blindly/)
})
