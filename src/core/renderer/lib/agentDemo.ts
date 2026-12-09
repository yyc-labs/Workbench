import type { ApprovalContext, ApprovalRequest } from '../../shared/approval/types'
import type { LocalAgentMessage, LocalAgentRunDetail, LocalAgentRunSummary, LocalAgentToolParam } from '../../shared/localAgent/types'

/** 演示会话固定 thread id：用于把演示审批和真实运行的审批区分开。 */
export const DEMO_THREAD_ID = 'demo-thread'

/** 演示输入框队列的固定 key（与 localAgentPendingKey 的拼接格式一致）。 */
export const DEMO_QUEUE_PROJECT_ID = 'agent-demo'
export const AGENT_DEMO_QUEUE_KEY = `${DEMO_QUEUE_PROJECT_ID}:${DEMO_THREAD_ID}`

/**
 * 工具调用演示入口是否对外展示。
 * 当前产品上不需要这个演示，统一隐藏侧栏与折叠轨上的入口；实现本体保留可用，
 * 需要恢复时把它改回 true 即可，无需改动页面代码。
 */
export const AGENT_DEMO_ENTRY_VISIBLE = false

export function isDemoApproval(request: ApprovalRequest): boolean {
  return request.context?.threadId === DEMO_THREAD_ID
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface ToolDemoLabels {
  prompt: string
  intro: string
  plan: string
  reasoning: string
  afterRead: string
  afterEdit: string
  beforeCommand: string
  commandRejected: string
  final: string
  followUp: string
  followPlan: string
  followAfter: string
  followFinal: string
  rejectedSummary: string
  compressed: string
  compressedSummary: string
  compressing: string
}

export interface StartAgentDemoInput {
  projectId: string
  projectPath: string
  labels: ToolDemoLabels
}

export interface ToolDemoInput {
  projectId: string
  projectPath: string
  labels: ToolDemoLabels
  existing: LocalAgentRunDetail | null
  turnIndex: number
  onUpdate: (detail: LocalAgentRunDetail) => void
  isCancelled: () => boolean
  /** 演示里的命令审批：交给主进程内存级审批通道，等用户点「执行 / 拒绝」后才继续。 */
  requestApproval: (input: { command: string; cwd: string; timeoutSec: number; context: ApprovalContext }) => Promise<boolean>
}

type DemoBlock =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; reasoning?: string; final?: boolean }
  | { kind: 'divider'; text: string }
  | {
      kind: 'tool'
      name: string
      target: string
      /** 关键参数摘要：演示也按真实工具卡的密度展示。 */
      params?: LocalAgentToolParam[]
      summary: string
      detail: string
      delayMs: number
      exitCode?: number | null
      requiresApproval?: boolean
    }

type DemoToolBlock = Extract<DemoBlock, { kind: 'tool' }>

const TOOL_EXAMPLES = {
  listFiles: { kind: 'tool', name: 'list_files', params: [{ name: 'path', value: '.' }], target: '.', summary: 'Listed 14 entries', detail: 'src/\ndocs/\npackage.json\nREADME.md\nAGENTS.md', delayMs: 650 },
  readApp: {
    kind: 'tool',
    name: 'read_file',
    target: 'src/App.tsx',
    params: [{ name: 'path', value: 'src/App.tsx' }],
    summary: 'Read src/App.tsx (lines 1-60 of 182)',
    detail: 'import { useEffect } from \'react\'\n\nexport function App() {\n  useEffect(() => {\n    // boot\n  }, [])\n\n  return <main className="app-shell" />\n}',
    delayMs: 850,
  },
  readNote: { kind: 'tool', name: 'read_file', target: 'docs/agent-demo.md', params: [{ name: 'path', value: 'docs/agent-demo.md' }], summary: 'Read docs/agent-demo.md (lines 1-8 of 8)', detail: '# Agent demo\nThis file is part of a local UI preview.\nNo files were written to disk.', delayMs: 600 },
  searchAgent: {
    kind: 'tool',
    name: 'search_text',
    target: 'agent',
    params: [
      { name: 'path', value: 'src' },
      { name: 'query', value: 'agent' },
    ],
    summary: '12 matches in 4 files',
    detail: 'src/agents/runner.ts:42: export function runAgent() {\nsrc/agents/types.ts:7: export interface AgentRun {\nREADME.md:18: ## Agent',
    delayMs: 750,
  },
  searchNote: {
    kind: 'tool',
    name: 'search_text',
    target: 'agent-demo',
    params: [
      { name: 'path', value: 'docs' },
      { name: 'query', value: 'agent-demo' },
    ],
    summary: '3 matches in 2 files',
    detail: 'docs/agent-demo.md:1: # Agent demo\nREADME.md:22: See docs/agent-demo.md',
    delayMs: 600,
  },
  replaceApp: {
    kind: 'tool',
    name: 'replace_in_file',
    target: 'src/App.tsx',
    params: [
      { name: 'path', value: 'src/App.tsx' },
      { name: 'edits', value: '2' },
    ],
    summary: 'Edited src/App.tsx (+2/-1)',
    detail: '-  return <main className="app-shell" />\n+  return <main className="app-shell" data-agent="ready" />\n+  // demo only',
    delayMs: 800,
  },
  writeNote: {
    kind: 'tool',
    name: 'write_file',
    target: 'docs/agent-demo.md',
    params: [
      { name: 'path', value: 'docs/agent-demo.md' },
      { name: 'mode', value: 'create' },
    ],
    summary: 'Created docs/agent-demo.md (+4)',
    detail: '+ # Agent demo\n+ This file is part of a local UI preview.\n+ No files were written to disk.',
    delayMs: 700,
  },
  runTests: {
    kind: 'tool',
    name: 'run_command',
    target: 'npm test -- --runInBand',
    params: [
      { name: 'command', value: 'npm test -- --runInBand' },
      { name: 'timeoutSec', value: '120' },
    ],
    summary: 'exit 0 in 1.3s',
    detail: 'PASS  src/agents/runner.test.ts\nPASS  src/agents/tools.test.ts\nTests: 18 passed, 18 total',
    delayMs: 700,
    exitCode: 0,
    requiresApproval: true,
  },
} satisfies Record<string, DemoToolBlock>

function buildBlocks(turnIndex: number, labels: ToolDemoLabels): DemoBlock[] {
  if (turnIndex === 0) {
    return [
      { kind: 'user', text: labels.prompt },
      { kind: 'assistant', text: labels.intro },
      { kind: 'assistant', text: labels.plan, reasoning: labels.reasoning },
      TOOL_EXAMPLES.listFiles,
      TOOL_EXAMPLES.readApp,
      { kind: 'assistant', text: labels.afterRead },
      TOOL_EXAMPLES.searchAgent,
      TOOL_EXAMPLES.replaceApp,
      { kind: 'assistant', text: labels.afterEdit },
      TOOL_EXAMPLES.writeNote,
      { kind: 'assistant', text: labels.beforeCommand },
      TOOL_EXAMPLES.runTests,
      { kind: 'divider', text: labels.compressed },
      { kind: 'assistant', text: labels.final, final: true },
    ]
  }
  return [
    { kind: 'user', text: labels.followUp },
    { kind: 'assistant', text: labels.followPlan },
    TOOL_EXAMPLES.readNote,
    TOOL_EXAMPLES.searchNote,
    { kind: 'assistant', text: labels.followAfter },
    TOOL_EXAMPLES.runTests,
    { kind: 'divider', text: labels.compressed },
    { kind: 'assistant', text: labels.followFinal, final: true },
  ]
}

export async function runToolCallDemo(input: ToolDemoInput): Promise<void> {
  const existing = input.existing
  const now = Date.now()
  const summary: LocalAgentRunSummary = existing
    ? { ...existing.summary, status: 'running', endedAt: null, error: null, pendingApproval: undefined }
    : {
        id: DEMO_THREAD_ID,
        threadId: DEMO_THREAD_ID,
        projectId: input.projectId || 'demo-project',
        projectPath: input.projectPath || 'demo/project',
        title: input.labels.prompt,
        status: 'running',
        modelId: 'demo',
        modelName: 'Demo',
        model: 'local-preview',
        step: 0,
        startedAt: now,
        endedAt: null,
        error: null,
        changeCount: 0,
        commandCount: 0,
      }
  const messages: LocalAgentMessage[] = existing ? existing.messages.map((message) => ({ ...message, tool: message.tool ? { ...message.tool } : undefined })) : []
  const blocks = buildBlocks(input.turnIndex, input.labels)

  const detail = (): LocalAgentRunDetail => ({
    summary: { ...summary },
    messages: messages.map((message) => ({ ...message, tool: message.tool ? { ...message.tool } : undefined })),
    changes: existing?.changes ?? [],
    journal: existing?.journal ?? [],
  })
  const emit = () => input.onUpdate(detail())
  const push = (message: LocalAgentMessage) => {
    messages.push(message)
    emit()
  }
  const updateMessage = (id: string, patch: Partial<LocalAgentMessage>) => {
    const index = messages.findIndex((message) => message.id === id)
    if (index < 0) return
    messages[index] = { ...messages[index], ...patch }
    emit()
  }
  const updateTool = (id: string, patch: Partial<NonNullable<LocalAgentMessage['tool']>>) => {
    const index = messages.findIndex((message) => message.id === id)
    if (index < 0 || !messages[index].tool) return
    messages[index] = { ...messages[index], tool: { ...messages[index].tool!, ...patch } }
    emit()
  }

  summary.status = 'running'
  emit()

  async function streamAssistant(text: string, blockIndex: number, reasoning?: string): Promise<void> {
    const id = `demo-a-${input.turnIndex}-${blockIndex}-${Date.now()}`
    push({ id, role: 'assistant', content: '', ...(reasoning ? { reasoning: '' } : {}), at: Date.now() })
    if (reasoning) {
      for (let cursor = 0; cursor < reasoning.length; cursor += 6) {
        if (input.isCancelled()) return
        updateMessage(id, { reasoning: reasoning.slice(0, cursor + 6) })
        await sleep(14)
      }
      await sleep(260)
    }
    for (let cursor = 0; cursor < text.length; cursor += 5) {
      if (input.isCancelled()) return
      updateMessage(id, { content: text.slice(0, cursor + 5) })
      await sleep(16)
    }
    updateMessage(id, { content: text })
  }

  for (const [blockIndex, block] of blocks.entries()) {
    if (input.isCancelled()) return
    if (block.kind === 'user') {
      push({ id: `demo-u-${input.turnIndex}-${blockIndex}-${Date.now()}`, role: 'user', content: block.text, at: Date.now() })
      await sleep(320)
      continue
    }
    if (block.kind === 'divider') {
      const id = `demo-sys-${input.turnIndex}-${blockIndex}-${Date.now()}`
      push({ id, role: 'system', content: input.labels.compressing, at: Date.now(), pending: true })
      await sleep(320)
      // 摘要按真实手动压缩的节奏流式增长，完成后分隔行折叠。
      const summary = input.labels.compressedSummary
      for (let cursor = 0; cursor < summary.length; cursor += 5) {
        if (input.isCancelled()) return
        updateMessage(id, { compressSummary: summary.slice(0, cursor + 5) })
        await sleep(16)
      }
      if (input.isCancelled()) return
      updateMessage(id, { content: block.text, pending: false, compressSummary: summary })
      await sleep(260)
      continue
    }
    if (block.kind === 'assistant') {
      await streamAssistant(block.text, blockIndex, block.reasoning)
      if (block.final) {
        summary.status = 'success'
        summary.endedAt = Date.now()
        emit()
      }
      await sleep(260)
      continue
    }

    summary.step += 1
    const id = `demo-tool-${input.turnIndex}-${blockIndex}-${Date.now()}`
    const startedAt = Date.now()
    push({
      id,
      role: 'tool',
      content: '',
      at: Date.now(),
      tool: { callId: id, name: block.name, source: 'builtin', status: 'running', target: block.target, ...(block.params ? { params: block.params } : {}) },
    })
    await sleep(block.delayMs)
    if (input.isCancelled()) return

    if (block.requiresApproval) {
      summary.status = 'waiting-approval'
      emit()
      const approved = await input
        .requestApproval({
          command: block.target,
          cwd: '.',
          timeoutSec: 120,
          context: { projectId: summary.projectId, runId: summary.id, threadId: summary.threadId },
        })
        .catch(() => false)
      if (input.isCancelled()) return
      summary.status = 'running'
      emit()
      if (!approved) {
        updateTool(id, { status: 'rejected', summary: input.labels.rejectedSummary, durationMs: Date.now() - startedAt })
        await streamAssistant(input.labels.commandRejected, blockIndex)
        await sleep(220)
        continue
      }
    }

    updateTool(id, {
      status: 'success',
      summary: block.summary,
      detail: block.detail,
      durationMs: Date.now() - startedAt,
      exitCode: block.exitCode,
    })
    if (block.name === 'run_command') summary.commandCount += 1
    if (block.name === 'replace_in_file' || block.name === 'write_file') summary.changeCount += 1
    await sleep(280)
  }
}
