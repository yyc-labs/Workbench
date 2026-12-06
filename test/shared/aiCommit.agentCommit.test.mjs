import assert from 'node:assert/strict'
import test from 'node:test'
import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { AGENT_MODEL_SEEDS, buildAgentCommitLaunchInput, buildAgentCommitPrompt, buildScriptCommitPrompt, buildWslAgentCommitArgs, extractAgentModelsFromCodexCache, extractAgentModelsFromHelp, normalizeAgentKey, normalizeCommitMessageInput, parseAgentCommitMessage } =
  loadTsModule('src/core/shared/aiCommit/agentCommit.ts')

test('models from help: codebuddy-style parenthesised list', () => {
  const help = ['Usage: codebuddy [options] [prompt]', '  -y, --yes              auto approve', '  --model <model>        model to use', '                         Currently supported: (hy3, hy3-235b, glm-4.6)', '  --verbose              verbose output'].join('\n')
  assert.deepEqual(extractAgentModelsFromHelp(help), ['hy3', 'hy3-235b', 'glm-4.6'])
})

test('models from help: claude-style quoted aliases and possible-values', () => {
  const help = ["--model <model>  Model alias: 'fable', 'opus', 'sonnet' or 'haiku'", ''].join('\n')
  assert.deepEqual(extractAgentModelsFromHelp(help), ['fable', 'opus', 'sonnet', 'haiku'])
  const clap = ['--model <MODEL>', '        Possible values: [gpt-5.1-codex, gpt-5.1-codex-mini, gpt-4.1]'].join('\n')
  assert.deepEqual(extractAgentModelsFromHelp(clap), ['gpt-5.1-codex', 'gpt-5.1-codex-mini', 'gpt-4.1'])
})

test('models from help: ignores type words, non-model tokens, and unrelated flags', () => {
  const help = ['  --mode <mode>        Possible values: [agent, default, none]', '  --model <model>      e.g. `placeholder`, 1234', '  --output text'].join('\n')
  assert.deepEqual(extractAgentModelsFromHelp(help), [])
  assert.deepEqual(extractAgentModelsFromHelp('no flags here\nmodel: something'), [])
})

test('models from codex cache: slug list, malformed json tolerated', () => {
  const json = JSON.stringify({ models: [{ slug: 'gpt-5.1-codex', display: 'x' }, { slug: 'gpt-5.1-codex-mini' }, { id: 'no-slug' }, null] })
  assert.deepEqual(extractAgentModelsFromCodexCache(json), ['gpt-5.1-codex', 'gpt-5.1-codex-mini'])
  assert.deepEqual(extractAgentModelsFromCodexCache('{not json'), [])
  assert.deepEqual(extractAgentModelsFromCodexCache('{"models": "x"}'), [])
})

test('launch input: builtin agent runs in headless mode, prompt via stdin for .cmd shims', () => {
  const claude = buildAgentCommitLaunchInput('claude', 'PROMPT TEXT', 'opus')
  assert.equal(claude.command, 'claude')
  assert.deepEqual(claude.args, ['--model', 'opus', '-p'])
  assert.equal(claude.stdin, 'PROMPT TEXT')

  // codex 的无头入口是 exec 子命令，提示词走 stdin。
  const codex = buildAgentCommitLaunchInput('codex', 'P')
  assert.deepEqual(codex, { command: 'codex', args: ['exec'], stdin: 'P' })

  // opencode 用 run 子命令，prompt 是位置参数。
  const opencode = buildAgentCommitLaunchInput('opencode', 'do it', 'gpt-5')
  assert.deepEqual(opencode, { command: 'opencode', args: ['--model', 'gpt-5', 'run', 'do it'] })

  // 未知 agent：命令名直传，prompt 作尾参（由用户保证是无头形状）。
  const custom = buildAgentCommitLaunchInput('my-cli', 'P', 'm1')
  assert.deepEqual(custom, { command: 'my-cli', args: ['--model', 'm1', 'P'] })
})

test('launch input: blank model adds no flag', () => {
  const args = buildAgentCommitLaunchInput('claude', 'P', '   ').args
  assert.ok(!args.includes('--model'))
})

test('wsl args: single-quoted bash chain with PATH lookup', () => {
  const args = buildWslAgentCommitArgs('Ubuntu', "/mnt/d/repo's", 'claude', ['--model', "o'opus", 'PROMPT'])
  assert.deepEqual(args.slice(0, 5), ['-d', 'Ubuntu', '--', 'bash', '-lc'])
  const inner = args[5]
  assert.ok(inner.startsWith(String.raw`set -euo pipefail cd '/mnt/d/repo'\''s' && command -v 'claude' >/dev/null && exec 'claude'`), inner)
  assert.ok(inner.includes(String.raw`'--model' 'o'\''opus' 'PROMPT'`), inner)
})

test('agent output parsing: marker block, inline marker, and conventional fallback', () => {
  assert.deepEqual(parseAgentCommitMessage('commit message:\nfeat: add undo support\n- 新增撤销状态机\n- 补 IPC 通道'), { title: 'feat: add undo support', bullets: ['- 新增撤销状态机', '- 补 IPC 通道'] })
  // 标记必须行首独立成行；混在客套话里的字样既不进标记分支，也没有行首 conventional 形状。
  assert.equal(parseAgentCommitMessage('Sure! Commit message: fix: handle empty diff\n- keep output clean'), null)
  assert.deepEqual(parseAgentCommitMessage('commit message: docs: tweak readme'), { title: 'docs: tweak readme', bullets: [] })
  assert.deepEqual(parseAgentCommitMessage('```text\nfeat: x\n```\n- bullet'), { title: 'feat: x', bullets: ['- bullet'] })
  // markdown 加粗的标题行不是要点；要点链在首个非 bullet 处截断。
  assert.deepEqual(parseAgentCommitMessage('refactor: y\n- **chore: notes**\n- real point\ntrailing prose\n- ignored'), { title: 'refactor: y', bullets: ['- real point'] })
  assert.equal(parseAgentCommitMessage('I could not generate anything useful.'), null)
  assert.equal(parseAgentCommitMessage(''), null)
  // 模型直接回 JSON 形状时也接受（与脚本通道的宽松口径一致）。
  assert.deepEqual(parseAgentCommitMessage('{"type":"feat","subject":"新增文件预览","bullets":["a","b"]}'), { title: 'feat: 新增文件预览', bullets: ['- a', '- b'] })
})

test('prompt: keeps agent out of git and caps the file list', () => {
  const files = Array.from({ length: 260 }, (_, i) => `src/f${i}.ts`)
  const prompt = buildAgentCommitPrompt({ repoRoot: '/repo', branch: 'main', statText: ' 2 files changed', files, maxBullets: 8, language: 'zh-CN' })
  assert.match(prompt, /Do not run any git command/)
  assert.match(prompt, /\(branch main\)/)
  assert.match(prompt, /Changed files \(200\)/)
  assert.match(prompt, /in Chinese/)
  assert.ok(!prompt.includes('src/f259.ts'))
})

test('script prompt: mirrors auto_commit New-AiPrompt JSON shape and clamps bullet limit', () => {
  const base = { filesText: 'a.ts\nb.ts', statText: ' 2 files changed, 3 insertions(+)', patchText: '@@ -1 +1 @@' }
  const prompt = buildScriptCommitPrompt({ ...base, maxBullets: 5 })
  assert.match(prompt, /Return JSON only with shape:/)
  assert.ok(prompt.includes('"bullets":["0-5 items, each <=50 chars"]'))
  assert.match(prompt, /^Files:\na\.ts\nb\.ts$/m)
  assert.match(prompt, /^Stats:\n2 files changed, 3 insertions\(\+\)$/m)
  assert.match(prompt, /^Patch:\n@@ -1 \+1 @@$/m)
  // bullet limit clamps to [1,20]; a non-finite/zero value falls back to 8.
  assert.ok(buildScriptCommitPrompt({ ...base, maxBullets: 99 }).includes('0-20 items'))
  assert.ok(buildScriptCommitPrompt({ ...base, maxBullets: -3 }).includes('0-1 items'))
  assert.ok(buildScriptCommitPrompt({ ...base, maxBullets: 0 }).includes('0-8 items'))
})

test('commit message input: web JSON {"type","subject","bullets"} becomes plain text', () => {
  assert.equal(normalizeCommitMessageInput('{"type":"fix","subject":"修复提交预检","bullets":["截断不再误报","补充测试"]}'), 'fix: 修复提交预检\n- 截断不再误报\n- 补充测试')
  // ```json 围栏包裹、bullets 带前导 - 或空串。
  assert.equal(normalizeCommitMessageInput('```json\n{"type":"feat","subject":"x","bullets":["- a","",null," b "]}\n```'), 'feat: x\n- a\n- b')
  // title/message 别名；无 type 时直接以 subject 作首行。
  assert.equal(normalizeCommitMessageInput('{"title":"docs: y","body":["note"]}'), 'docs: y\n- note')
  assert.equal(normalizeCommitMessageInput('{"message":"chore: z"}'), 'chore: z')
  // 网页渲染把空格转成 HTML 实体（&#x20;）后复制回来的 JSON。
  assert.equal(normalizeCommitMessageInput('{\n&#x20; "type": "feat",\n&#x20; "subject": "新增文件预览",\n&#x20; "bullets": ["a", "b"]\n}'), 'feat: 新增文件预览\n- a\n- b')
  // 网页复制的 markdown 渲染文本：行尾硬换行反斜杠 + &#x20; 实体同时出现。
  const webCopy = ['{\\', '&#x20; "type": "feat",\\', '&#x20; "subject": "新增文件预览并重构AI提交与项目运行管理",\\', '&#x20; "bullets": [\\', '&#x20;   "重构AI Commit生成流程",\\', '&#x20;   "优化Git批量暂存"\\', '&#x20; ]\\', '}'].join('\n')
  assert.equal(normalizeCommitMessageInput(webCopy), 'feat: 新增文件预览并重构AI提交与项目运行管理\n- 重构AI Commit生成流程\n- 优化Git批量暂存')
})

test('commit message input: non-JSON or shape-mismatched text passes through untouched', () => {
  const plain = 'feat: 手写提交信息\n- 保持原样'
  assert.equal(normalizeCommitMessageInput(plain), plain)
  const broken = '{"type":"fix","subject":'
  assert.equal(normalizeCommitMessageInput(broken), broken)
  // 合法 JSON 但缺 subject/title/message：不猜测，原样返回。
  const shapeless = '{"type":"fix","bullets":["a"]}'
  assert.equal(normalizeCommitMessageInput(shapeless), shapeless)
  assert.equal(normalizeCommitMessageInput(''), '')
})

test('seeds & keys: normalize uses template binary; claude keeps alias seeds', () => {
  assert.equal(normalizeAgentKey(' Codex '), 'codex')
  assert.equal(normalizeAgentKey('my-cli'), 'my-cli')
  assert.deepEqual([...AGENT_MODEL_SEEDS.claude], ['fable', 'opus', 'sonnet', 'haiku'])
})
