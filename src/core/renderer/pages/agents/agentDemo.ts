import type { LocalAgentMessage, LocalAgentRunDetail, LocalAgentRunSummary } from '../../../shared/localAgent/types'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface ToolDemoLabels {
  prompt: string
  intro: string
  afterRead: string
  afterEdit: string
  final: string
  followUp: string
  followPlan: string
  followAfter: string
  followFinal: string
}

export interface ToolDemoInput {
  projectId: string
  projectPath: string
  labels: ToolDemoLabels
  existing: LocalAgentRunDetail | null
  turnIndex: number
  onUpdate: (detail: LocalAgentRunDetail) => void
  isCancelled: () => boolean
}

type DemoBlock =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; final?: boolean }
  | {
      kind: 'tool'
      name: string
      target: string
      summary: string
      detail: string
      delayMs: number
      exitCode?: number | null
    }

type DemoToolBlock = Extract<DemoBlock, { kind: 'tool' }>

const TOOL_EXAMPLES = {
  listFiles: { kind: 'tool', name: 'list_files', target: '.', summary: 'Listed 14 entries', detail: 'src/\ndocs/\npackage.json\nREADME.md\nAGENTS.md', delayMs: 650 },
  readApp: {
    kind: 'tool',
    name: 'read_file',
    target: 'src/App.tsx',
    summary: 'Read src/App.tsx (lines 1-60 of 182)',
    detail: 'import { useEffect } from \'react\'\n\nexport function App() {\n  useEffect(() => {\n    // boot\n  }, [])\n\n  return <main className="app-shell" />\n}',
    delayMs: 850,
  },
  readNote: { kind: 'tool', name: 'read_file', target: 'docs/agent-demo.md', summary: 'Read docs/agent-demo.md (lines 1-8 of 8)', detail: '# Agent demo\nThis file is part of a local UI preview.\nNo files were written to disk.', delayMs: 600 },
  searchAgent: {
    kind: 'tool',
    name: 'search_text',
    target: 'agent',
    summary: '12 matches in 4 files',
    detail: 'src/agents/runner.ts:42: export function runAgent() {\nsrc/agents/types.ts:7: export interface AgentRun {\nREADME.md:18: ## Agent',
    delayMs: 750,
  },
  searchNote: { kind: 'tool', name: 'search_text', target: 'agent-demo', summary: '3 matches in 2 files', detail: 'docs/agent-demo.md:1: # Agent demo\nREADME.md:22: See docs/agent-demo.md', delayMs: 600 },
  replaceApp: { kind: 'tool', name: 'replace_in_file', target: 'src/App.tsx', summary: 'Edited src/App.tsx (+2/-1)', detail: '-  return <main className="app-shell" />\n+  return <main className="app-shell" data-agent="ready" />\n+  // demo only', delayMs: 800 },
  writeNote: { kind: 'tool', name: 'write_file', target: 'docs/agent-demo.md', summary: 'Created docs/agent-demo.md (+4)', detail: '+ # Agent demo\n+ This file is part of a local UI preview.\n+ No files were written to disk.', delayMs: 700 },
  runTests: { kind: 'tool', name: 'run_command', target: 'npm test -- --runInBand', summary: 'exit 0 in 1.3s', detail: 'PASS  src/agents/runner.test.ts\nPASS  src/agents/tools.test.ts\nTests: 18 passed, 18 total', delayMs: 1100, exitCode: 0 },
} satisfies Record<string, DemoToolBlock>

function buildBlocks(turnIndex: number, labels: ToolDemoLabels): DemoBlock[] {
  if (turnIndex === 0) {
    return [
      { kind: 'user', text: labels.prompt },
      { kind: 'assistant', text: labels.intro },
      TOOL_EXAMPLES.listFiles,
      TOOL_EXAMPLES.readApp,
      { kind: 'assistant', text: labels.afterRead },
      TOOL_EXAMPLES.searchAgent,
      TOOL_EXAMPLES.replaceApp,
      { kind: 'assistant', text: labels.afterEdit },
      TOOL_EXAMPLES.writeNote,
      TOOL_EXAMPLES.runTests,
      { kind: 'assistant', text: labels.final, final: true },
    ]
  }
  return [{ kind: 'user', text: labels.followUp }, { kind: 'assistant', text: labels.followPlan }, TOOL_EXAMPLES.readNote, TOOL_EXAMPLES.searchNote, { kind: 'assistant', text: labels.followAfter }, TOOL_EXAMPLES.runTests, { kind: 'assistant', text: labels.followFinal, final: true }]
}

export async function runToolCallDemo(input: ToolDemoInput): Promise<void> {
  const existing = input.existing
  const now = Date.now()
  const summary: LocalAgentRunSummary = existing
    ? { ...existing.summary, status: 'running', endedAt: null, error: null, pendingApproval: undefined }
    : {
        id: 'demo-thread',
        threadId: 'demo-thread',
        projectId: input.projectId || 'demo-project',
        projectPath: input.projectPath || 'demo/project',
        title: input.labels.prompt,
        status: 'running',
        modelId: 'demo',
        modelName: 'Demo',
        model: 'local-preview',
        step: 0,
        maxSteps: 0,
        startedAt: now,
        endedAt: null,
        error: null,
        changeCount: 0,
        commandCount: 0,
      }
  const messages: LocalAgentMessage[] = existing ? existing.messages.map((message) => ({ ...message, tool: message.tool ? { ...message.tool } : undefined })) : []
  const blocks = buildBlocks(input.turnIndex, input.labels)
  summary.maxSteps = Math.max(summary.step + blocks.filter((block) => block.kind === 'tool').length, summary.maxSteps)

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

  async function streamAssistant(text: string, blockIndex: number): Promise<void> {
    const id = `demo-a-${input.turnIndex}-${blockIndex}-${Date.now()}`
    push({ id, role: 'assistant', content: '', at: Date.now() })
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
    if (block.kind === 'assistant') {
      if (block.final) {
        summary.status = 'success'
        summary.endedAt = Date.now()
        emit()
      }
      await streamAssistant(block.text, blockIndex)
      await sleep(260)
      continue
    }

    summary.step += 1
    const id = `demo-tool-${input.turnIndex}-${blockIndex}-${Date.now()}`
    push({
      id,
      role: 'tool',
      content: '',
      at: Date.now(),
      tool: { callId: id, name: block.name, source: 'builtin', status: 'running', target: block.target },
    })
    await sleep(block.delayMs)
    if (input.isCancelled()) return
    updateTool(id, {
      status: 'success',
      summary: block.summary,
      detail: block.detail,
      durationMs: block.delayMs,
      exitCode: block.exitCode,
    })
    if (block.name === 'run_command') summary.commandCount += 1
    if (block.name === 'replace_in_file' || block.name === 'write_file') summary.changeCount += 1
    await sleep(280)
  }
}
