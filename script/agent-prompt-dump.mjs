#!/usr/bin/env node
/**
 * 按真实构建函数把内置 Agent 的请求前缀“按结构顺序”拼出来并打印，方便核对缓存前缀与文案。
 *
 * 顺序：[system] → [tools] → [messages]（projectContext 作为 messages 里第一条 user，随后是本轮 user）。
 * 末尾附带子 Agent（run_subagent）独有的那段 user 指令；它的 system / projectContext 与父对话逐字节相同。
 *
 * 用法：
 *   node script/agent-prompt-dump.mjs [options]
 *
 * 选项：
 *   --project=<dir>     项目根（默认当前工作目录；memory/AGENTS 从这里读）
 *   --shell=bash        使用 WSL bash 的 Shell 段（默认 pwsh）
 *   --no-vision         去掉视觉工具（read_image / browser_screenshot）
 *   --no-browser        去掉全部 browser_* 工具
 *   --tools=full|names|none   工具打印方式（默认 full：打印每个工具的 description + parameters；
 *                              names 只列名、none 不打印，用于缩短输出）
 *   --prompt=<text>     本轮 user 文本（默认占位）
 *   --no-agents         项目上下文里不放 AGENTS.md（null，不读盘）
 *   --no-subagent       不打印子 Agent 段
 *   --goal=<text>       子 Agent 的 goal（默认占位）
 *   --context=<text>    子 Agent 的 context（可选）
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadTsModule, resolveFromRepo } from '../test/helpers/load-ts-module.mjs'

const { buildLocalAgentSystemPrompt, buildLocalAgentProjectContext } = loadTsModule('src/core/electron/main/local-agent/system-prompt.ts')
const { localAgentToolDefinitionsForModel } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')
const { buildLocalAgentSubagentPrompt } = loadTsModule('src/core/electron/main/local-agent/subagent-prompt.ts')

function parseArgs(argv) {
  const opts = {
    project: process.cwd(),
    shell: 'pwsh',
    vision: true,
    browser: true,
    tools: 'full',
    prompt: '把 src/foo.ts 里的 parseConfig 改成支持环境变量覆盖，并补一个单测。',
    agents: true,
    subagent: true,
    goal: '梳理 src 目录下所有导出函数，给出一张“函数 → 用途”的清单。',
    context: undefined,
  }
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      printUsage()
      process.exit(0)
    }
    const [key, ...rest] = raw.split('=')
    const value = rest.join('=')
    switch (key) {
      case '--project':
        opts.project = resolve(value)
        break
      case '--shell':
        opts.shell = value === 'bash' ? 'bash (WSL)' : 'pwsh'
        break
      case '--no-vision':
        opts.vision = false
        break
      case '--no-browser':
        opts.browser = false
        break
      case '--tools':
        opts.tools = value === 'full' || value === 'none' ? value : 'names'
        break
      case '--prompt':
        opts.prompt = value
        break
      case '--no-agents':
        opts.agents = false
        break
      case '--no-subagent':
        opts.subagent = false
        break
      case '--goal':
        opts.goal = value
        break
      case '--context':
        opts.context = value
        break
      default:
        if (raw.startsWith('--')) {
          console.error(`未知选项：${raw}`)
          printUsage()
          process.exit(1)
        }
    }
  }
  return opts
}

function printUsage() {
  console.log('用法：node script/agent-prompt-dump.mjs [--project=<dir>] [--shell=bash] [--no-vision] [--no-browser] [--tools=full|names|none] [--prompt=<text>] [--no-agents] [--no-subagent] [--goal=<text>] [--context=<text>]')
}

function banner(title) {
  console.log(`\n========== ${title} ==========`)
}

function printTools(definitions, mode) {
  if (mode === 'none') {
    console.log(`（${definitions.length} 个工具，按 --tools=none 省略）`)
    return
  }
  if (mode === 'names') {
    console.log(`共 ${definitions.length} 个（description / parameters 省略；--tools=full 查看）`)
    for (const definition of definitions) console.log(`- ${definition.function.name}`)
    return
  }
  console.log(`共 ${definitions.length} 个（full）`)
  for (const definition of definitions) {
    console.log(`\n- ${definition.function.name}`)
    console.log(`  description: ${definition.function.description}`)
    console.log(`  parameters: ${JSON.stringify(definition.function.parameters)}`)
  }
}

function resolveSkillsRoot() {
  if (process.env.YWORKBENCH_SKILLS_ROOT) return resolve(process.env.YWORKBENCH_SKILLS_ROOT)
  const devRoot = resolveFromRepo('skills')
  return existsSync(join(devRoot, 'manifest.json')) ? devRoot : null
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const shellLabel = opts.shell
  const skillsRoot = resolveSkillsRoot()

  const system = await buildLocalAgentSystemPrompt({ skillsRoot })
  const projectContext = await buildLocalAgentProjectContext(opts.project, opts.agents ? undefined : null, shellLabel)
  const tools = localAgentToolDefinitionsForModel(opts.vision, opts.browser)

  console.log('# Agent 请求结构（按 [system] → [tools] → [messages] 拼装）')
  console.log(`# project=${opts.project}`)
  console.log(`# shell=${shellLabel}  vision=${opts.vision}  browser=${opts.browser}  skills=${skillsRoot ?? '(none)'}`)

  banner('[1] system message')
  console.log(system)

  banner(`[2] tools（${tools.length}）`)
  printTools(tools, opts.tools)

  banner('[3] messages[0] role=user ← 固定项目上下文')
  console.log(projectContext)

  banner('[4] messages[1] role=user ← 本轮用户输入')
  console.log(opts.prompt)

  if (opts.subagent) {
    const subagentUser = buildLocalAgentSubagentPrompt(opts.goal, opts.context)
    banner('[5] 子 Agent（run_subagent）')
    console.log('# system 与 [1] 逐字节相同；projectContext 与 [3] 相同（父与子共用）')
    if (opts.tools === 'full') {
      console.log(`\n--- 子 Agent tools（此处假定与主 Agent 同能力，共 ${tools.length} 个）---`)
      printTools(tools, 'full')
    } else {
      console.log(`\n--- 子 Agent tools 与 [2] 相同（${tools.length} 个），此处不重复；用 --tools=full 可全量再看一遍 ---`)
    }
    console.log('\n--- 子 Agent user 消息 ---')
    console.log(subagentUser)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
