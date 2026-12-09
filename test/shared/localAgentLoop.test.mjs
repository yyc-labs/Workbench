import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import Module, { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadTsModule, resolveFromRepo } from '../helpers/load-ts-module.mjs'

const { runLocalAgentLoop } = loadTsModule('src/core/electron/main/local-agent/react-loop.ts')
const { buildWireMessages } = loadTsModule('src/core/electron/main/local-agent/llm-client.ts')

const LLM_CLIENT_PATH = resolveFromRepo('src/core/electron/main/local-agent/llm-client.ts')
const fileRequire = createRequire(resolveFromRepo('index.js'))

/**
 * react-loop 直接 import llm-client，没有注入点；它转译成 CommonJS 后按属性取函数，
 * 所以替换 require 缓存里的那份导出即可接管模型响应。
 */
function stubChatCompletion(respond) {
  if (!Module._cache[LLM_CLIENT_PATH]) fileRequire(LLM_CLIENT_PATH)
  const calls = []
  Module._cache[LLM_CLIENT_PATH].exports.requestChatCompletion = async (input) => {
    calls.push(input)
    return respond(calls.length, input)
  }
  return calls
}

const TEST_MODEL = { id: 'm1', name: 'm1', protocol: 'openai_chat', baseUrl: 'https://example.test/v1', model: 'test-model' }

function reply(overrides) {
  return { content: '', toolCalls: [], finishReason: 'stop', durationMs: 1, firstTokenMs: 1, ...overrides }
}

function baseOptions(overrides) {
  const journaled = []
  return {
    journaled,
    options: {
      projectId: 'p1',
      runId: 'r1',
      projectPath: '.',
      locale: 'en-US',
      model: TEST_MODEL,
      maxFileWriteBytes: 1024,
      getCommandPolicy: () => ({ commandPolicy: 'ask', commandAllowPatterns: [], commandDenyPatterns: [] }),
      exclusions: { directories: [], files: [] },
      tools: [],
      wslDistro: 'Ubuntu',
      systemPrompt: 'system',
      userPrompt: 'user',
      signal: new AbortController().signal,
      emitMessage: async () => undefined,
      updateMessage: async () => undefined,
      emitMessagePreview: () => undefined,
      setStatus: async () => undefined,
      journal: async (type, data) => {
        journaled.push({ type, data })
      },
      requestApproval: async () => false,
      requestFileWrite: async () => false,
      prepareWrite: async () => 0,
      localAgentStorageDir: '',
      askUser: async () => null,
      callAppTool: async () => ({ ok: true, summary: '' }),
      recordChange: async () => undefined,
      ...overrides,
    },
  }
}

test('an aborted signal stops as cancelled before calling the model', async () => {
  const controller = new AbortController()
  controller.abort()
  const { options } = baseOptions({ signal: controller.signal })
  assert.equal(await runLocalAgentLoop(options), 'cancelled')
})

test('carries the model reasoning into the next request without polluting the stored message', async () => {
  const calls = stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ reasoning: 'I already read the drop listener.', toolCalls: [{ id: 'c1', name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'done' })))
  const persisted = []
  const { options } = baseOptions({ updateMessage: async (message) => persisted.push({ ...message }) })

  assert.equal(await runLocalAgentLoop(options), 'success')
  const sent = calls[1].messages.find((message) => message.role === 'assistant' && message.tool_calls)
  assert.equal(sent.reasoning, 'I already read the drop listener.')

  const uiMessage = persisted.find((message) => message.role === 'assistant')
  assert.equal(uiMessage.content, '')
  assert.equal(uiMessage.reasoning, 'I already read the drop listener.')
})

test('finishes with the model reasoning when it returns neither text nor tool calls', async () => {
  const calls = stubChatCompletion(() => reply({ reasoning: 'Nothing to change; the behaviour already exists.' }))
  const { options } = baseOptions()
  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.equal(calls.length, 1)
})

test('an identical repeated read call gets one notice and keeps the run going', async () => {
  const emitted = []
  const calls = stubChatCompletion((callNumber) => (callNumber <= 6 ? reply({ toolCalls: [{ id: `c${callNumber}`, name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({ emitMessage: async (message) => emitted.push(message) })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.equal(calls.length, 7)
  // 同一指纹只提示一次，而且提示不打断运行。
  assert.equal(emitted.filter((message) => message.id.startsWith('system-repeat-hint')).length, 1)
  assert.equal(emitted.filter((message) => message.id.startsWith('system-stall')).length, 0)
})

test('reminds the model at 15 steps softly and again at 30, then stays quiet', async () => {
  const emitted = []
  const calls = stubChatCompletion((callNumber) => (callNumber <= 45 ? reply({ toolCalls: [{ id: `c${callNumber}`, name: 'app_git_diff', arguments: JSON.stringify({ files: callNumber }) }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({ emitMessage: async (message) => emitted.push(message) })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.equal(calls.length, 46)
  const nudges = emitted.filter((message) => message.id.startsWith('system-stall-nudge'))
  // 只提醒两次：第一档语气轻（允许继续读），第二档收紧并声明是本轮最后一次；之后不再提醒，也不中断运行。
  assert.equal(nudges.length, 2)
  assert.match(nudges[0].content, /keep reading/)
  // 第一档也把「读法不清楚就问用户」列为出口。
  assert.match(nudges[0].content, /ask_user/)
  assert.match(nudges[1].content, /last reminder/)
  // 第二档也给出「还不清楚就问用户」这个出口。
  assert.match(nudges[1].content, /ask_user/)
  const sent = calls
    .at(-1)
    .messages.map((message) => message.content ?? '')
    .join('\n')
  // 两档都进模型上下文，不是只给界面看的提示。
  assert.ok(sent.includes('keep reading'), 'the first reminder must reach the model')
  assert.ok(sent.includes('last reminder'), 'the second reminder must reach the model')
})

test('a sub-agent step budget wraps up with a tool-free request instead of looping forever', async () => {
  const emitted = []
  const toolDefinition = { type: 'function', function: { name: 'app_git_diff', description: '', parameters: {} } }
  const calls = stubChatCompletion((callNumber) => (callNumber <= 3 ? reply({ toolCalls: [{ id: `c${callNumber}`, name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'Partial report: two sections verified.' })))
  const { options, journaled } = baseOptions({
    tools: [toolDefinition],
    maxSteps: 2,
    emitMessage: async (message) => emitted.push(message),
  })

  // 到顶不是硬中断：收回工具（模型无法再调用），用一次无工具请求逼它把已有结论写成报告。
  assert.equal(await runLocalAgentLoop(options), 'stalled')
  assert.equal(calls.length, 3)
  assert.equal(calls[0].tools.length, 1)
  assert.equal(calls[2].tools.length, 0)
  assert.equal(journaled.filter((entry) => entry.type === 'run.step-budget').length, 1)
  const notice = emitted.filter((message) => message.id.startsWith('system-step-budget'))
  assert.equal(notice.length, 1)
  assert.ok(
    calls[2].messages.some((message) => message.content === notice[0].content),
    'the wrap-up notice must reach the model',
  )
})

test('productive steps keep the no-progress counter from firing', async () => {
  const emitted = []
  const calls = stubChatCompletion((callNumber) => (callNumber <= 20 ? reply({ toolCalls: [{ id: `w${callNumber}`, name: 'app_start_run_task', arguments: JSON.stringify({ taskId: callNumber }) }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({ emitMessage: async (message) => emitted.push(message) })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.equal(calls.length, 21)
  assert.equal(emitted.filter((message) => message.id.startsWith('system-stall')).length, 0)
})

test('reports how many messages were actually sent to the model', async () => {
  const statuses = []
  stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({ setStatus: async (_status, extra) => statuses.push(extra ?? {}) })

  await runLocalAgentLoop(options)
  const last = statuses.at(-1)
  assert.equal(typeof last.sentMessages, 'number')
  assert.equal(last.totalMessages, last.sentMessages)
})

test('drops whole rounds instead of cutting inside a tool result', async () => {
  const calls = stubChatCompletion((callNumber) => (callNumber <= 5 ? reply({ toolCalls: [{ id: `c${callNumber}`, name: 'app_git_diff', arguments: JSON.stringify({ call: callNumber }) }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({
    model: { ...TEST_MODEL, contextWindow: 1_000 },
    callAppTool: async () => ({ ok: true, summary: 's', data: { blob: 'y'.repeat(1_500) } }),
  })

  await runLocalAgentLoop(options)
  const request = calls.at(-1).messages
  assert.ok(request.length < 12, `expected trimming to drop history, got ${request.length} messages`)
  assert.notEqual(request[2].role, 'tool')
})

test('merges reasoning into the wire content only in merge mode', () => {
  const wire = buildWireMessages(
    [
      { role: 'assistant', content: '', reasoning: 'plan', tool_calls: [] },
      { role: 'assistant', content: 'answer', reasoning: 'plan2' },
      { role: 'assistant', content: 'plain' },
    ],
    'merge',
  )
  assert.equal(wire[0].content, 'plan')
  assert.equal(wire[0].reasoning, undefined)
  assert.equal(wire[1].content, 'plan2\n\nanswer')
  assert.equal(wire[2].content, 'plain')
})

test('image messages become content blocks and drop attachment refs from the wire', () => {
  const wire = buildWireMessages([{ role: 'user', content: 'look', images: [{ path: '/tmp/x.png', mimeType: 'image/png' }], imageData: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAA' }] }])
  assert.deepEqual(wire[0].content, [
    { type: 'text', text: 'look' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
  ])
  assert.equal(wire[0].images, undefined)
  assert.equal(wire[0].imageData, undefined)
})

test('user attachments hydrate to data URLs for the request while history keeps path refs', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-image-'))
  const file = path.join(dir, 'shot.png')
  await fs.writeFile(file, Buffer.from('fake-png'))
  try {
    const calls = stubChatCompletion(() => reply({ content: 'ok' }))
    const { options } = baseOptions({ userAttachments: [{ id: 'a1', name: 'shot.png', mimeType: 'image/png', width: 10, height: 10, path: file }] })
    assert.equal(await runLocalAgentLoop(options), 'success')
    const user = calls[0].messages.find((message) => message.role === 'user')
    assert.equal(user.images[0].path, file)
    assert.match(user.imageData[0].dataUrl, /^data:image\/png;base64,/)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('ask_user hands every question to the user and returns per-question answers to the model', async () => {
  const asked = []
  const calls = stubChatCompletion((callNumber) =>
    callNumber === 1
      ? reply({
          toolCalls: [
            {
              id: 'q1',
              name: 'ask_user',
              arguments: JSON.stringify({
                questions: [
                  { question: '拖进哪里？', options: ['拖进主窗口', '拖进文件树'] },
                  { question: '保留哪些改动？', options: ['只保留标记', '保留两边'], multiple: true },
                ],
              }),
            },
          ],
        })
      : reply({ content: 'done' }),
  )
  const { options } = baseOptions({
    askUser: async (input) => {
      asked.push(input)
      return { answers: [['拖进主窗口'], ['只保留标记', '保留两边']], supplement: null }
    },
  })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.deepEqual(asked, [
    {
      questions: [
        { question: '拖进哪里？', options: ['拖进主窗口', '拖进文件树'] },
        { question: '保留哪些改动？', options: ['只保留标记', '保留两边'], multiple: true },
      ],
    },
  ])
  const toolMessage = calls[1].messages.find((message) => message.role === 'tool')
  assert.match(toolMessage.content, /拖进主窗口/)
  assert.match(toolMessage.content, /保留两边/)
})

test('a supplement is listed on its own line instead of inside a question answer', async () => {
  const calls = stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ toolCalls: [{ id: 'q1', name: 'ask_user', arguments: JSON.stringify({ questions: [{ question: '拖进哪里？', options: ['甲', '乙'] }] }) }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({ askUser: async () => ({ answers: [['甲']], supplement: '顺便把测试也跑一下' }) })

  assert.equal(await runLocalAgentLoop(options), 'success')
  const toolMessage = calls[1].messages.find((message) => message.role === 'tool')
  assert.match(toolMessage.content, /"userNote":"顺便把测试也跑一下"/)
  // 关键：补充不混进任何一题的答案，题目答案仍然只有选项原文。
  assert.match(toolMessage.content, /"answer":\["甲"\]/)
})

test('skipping the questions tells the model to decide instead of looping back', async () => {
  const calls = stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ toolCalls: [{ id: 'q1', name: 'ask_user', arguments: JSON.stringify({ questions: [{ question: '拖进哪里？', options: ['甲', '乙'] }] }) }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({ askUser: async () => null })

  assert.equal(await runLocalAgentLoop(options), 'success')
  const toolMessage = calls[1].messages.find((message) => message.role === 'tool')
  assert.match(toolMessage.content, /"answered":false/)
})

test('running tool messages expose the command or path before the result lands', async () => {
  const emitted = []
  stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'app_git_diff', arguments: JSON.stringify({ path: 'src/a.ts' }) }] }) : reply({ content: 'done' })))
  const { options } = baseOptions({
    emitMessage: async (message) => emitted.push({ ...message, tool: message.tool ? { ...message.tool } : null }),
  })

  await runLocalAgentLoop(options)
  const running = emitted.find((message) => message.role === 'tool' && message.tool?.status === 'running')
  assert.equal(running.tool.target, 'src/a.ts')
})

test('revert notice is appended inside the user message and prior history keeps its order', async () => {
  const batches = []
  stubChatCompletion((_callNumber, input) => {
    batches.push(input.messages.map((message) => ({ ...message })))
    return reply({ content: 'done' })
  })
  const prior = [
    { role: 'user', content: 'first request' },
    { role: 'assistant', content: 'first answer' },
  ]
  const { options } = baseOptions({ priorMessages: prior, userPrompt: 'do it', revertNotice: '[App note] the user reverted the last run' })

  assert.equal(await runLocalAgentLoop(options), 'success')
  const sent = batches[0]
  assert.equal(sent[0].role, 'system')
  assert.equal(sent[0].content, 'system')
  assert.deepEqual(
    sent.slice(1, 3).map((message) => message.content),
    ['first request', 'first answer'],
  )
  const userMessage = sent[sent.length - 1]
  assert.equal(userMessage.role, 'user')
  assert.equal(userMessage.content, 'do it\n\n[App note] the user reverted the last run')
})

test('run_subagent returns only the child report and records its usage on the parent run', async () => {
  const calls = stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'run_subagent', arguments: JSON.stringify({ goal: 'find the entry point', context: 'src/' }) }] }) : reply({ content: 'done', usage: { inputTokens: 10, outputTokens: 5 } })))
  const persisted = []
  const statuses = []
  const requests = []
  const { options } = baseOptions({
    maxSubagentDepth: 2,
    subagentDepth: 0,
    runSubagent: async (input) => {
      requests.push(input)
      input.onProgress({ step: 1, toolName: 'search_text', toolStatus: 'running' })
      return {
        ok: true,
        answer: 'Entry point is src/main.ts.',
        steps: 3,
        status: 'success',
        usage: { inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, reasoningTokens: 0, cacheWriteInputTokens: 0, calls: 2 },
        transcriptPath: '/tmp/subagent.json',
      }
    },
    updateMessage: async (message) => persisted.push({ ...message, tool: message.tool ? { ...message.tool } : null }),
    setStatus: async (_status, extra) => statuses.push(extra ?? {}),
  })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.equal(requests[0].goal, 'find the entry point')
  assert.equal(requests[0].context, 'src/')
  const toolResult = calls[1].messages.find((message) => message.role === 'tool')
  assert.match(toolResult.content, /Entry point is src\/main\.ts\./)
  const finalTool = persisted.filter((message) => message.role === 'tool').at(-1)
  assert.equal(finalTool.tool.subagent.status, 'success')
  assert.equal(finalTool.tool.subagent.steps, 3)
  assert.equal(finalTool.tool.subagent.transcriptPath, '/tmp/subagent.json')
  const lastUsage = statuses.filter((extra) => extra.usage).at(-1)
  // 父请求 10 input + 子 Agent 100 input：成本记在父 run 上。
  assert.equal(lastUsage.usage.inputTokens, 110)
  assert.equal(lastUsage.usage.calls, 3)
})

test('ask_user can be rejected at execution time when a run forbids it', async () => {
  const calls = stubChatCompletion((callNumber) => (callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'ask_user', arguments: JSON.stringify({ questions: [{ question: 'which one?', options: ['a', 'b'] }] }) }] }) : reply({ content: 'done' })))
  let asked = false
  const { options } = baseOptions({
    allowAskUser: false,
    askUser: async () => {
      asked = true
      return null
    },
  })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.equal(asked, false)
  const toolResult = calls[1].messages.find((message) => message.role === 'tool')
  assert.match(toolResult.content, /cannot ask the user directly/)
})

const TITLE_TOOL = { type: 'function', function: { name: 'app_set_thread_title', description: 'name the conversation', parameters: {} } }

/** 循环把 messages 数组原地传递：每次请求必须当场采样，事后再看就是同一个引用的最终内容。 */
function countTitleReminders(input) {
  return input.messages.filter((message) => message.role === 'system' && message.content.includes('app_set_thread_title')).length
}

test('reminds the model once when a fresh conversation stays unnamed after the first tool batch', async () => {
  const reminderCounts = []
  const calls = stubChatCompletion((callNumber, input) => {
    reminderCounts.push(countTitleReminders(input))
    return callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'done' })
  })
  const { journaled, options } = baseOptions({ tools: [TITLE_TOOL] })

  assert.equal(await runLocalAgentLoop(options), 'success')
  // 第一批工具结果回填后才注入，且只注入一次。
  assert.deepEqual(reminderCounts, [0, 1])
  assert.equal(calls.length, 2)
  assert.equal(journaled.filter((entry) => entry.type === 'thread-title.reminder').length, 1)
})

test('skips the title reminder once the model already named the conversation', async () => {
  const reminderCounts = []
  stubChatCompletion((callNumber, input) => {
    reminderCounts.push(countTitleReminders(input))
    return callNumber === 1
      ? reply({
          toolCalls: [
            { id: 'c1', name: 'app_set_thread_title', arguments: JSON.stringify({ title: 'Fix login timeout' }) },
            { id: 'c2', name: 'app_git_diff', arguments: '{}' },
          ],
        })
      : reply({ content: 'done' })
  })
  const { journaled, options } = baseOptions({ tools: [TITLE_TOOL] })

  assert.equal(await runLocalAgentLoop(options), 'success')
  assert.deepEqual(reminderCounts, [0, 0])
  assert.equal(journaled.filter((entry) => entry.type === 'thread-title.reminder').length, 0)
})

test('keeps quiet on continuation runs and for sub-agents', async () => {
  const continuationCounts = []
  stubChatCompletion((callNumber, input) => {
    continuationCounts.push(countTitleReminders(input))
    return callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'done' })
  })
  const continuation = baseOptions({ tools: [TITLE_TOOL], priorMessages: [{ role: 'user', content: 'earlier turn' }] })
  assert.equal(await runLocalAgentLoop(continuation.options), 'success')
  assert.deepEqual(continuationCounts, [0, 0])

  const subagentCounts = []
  stubChatCompletion((callNumber, input) => {
    subagentCounts.push(countTitleReminders(input))
    return callNumber === 1 ? reply({ toolCalls: [{ id: 'c1', name: 'app_git_diff', arguments: '{}' }] }) : reply({ content: 'done' })
  })
  // 子 Agent 的工具面里没有命名工具，即便误传了定义也不应该触发。
  const child = baseOptions({ tools: [TITLE_TOOL], subagentDepth: 1 })
  assert.equal(await runLocalAgentLoop(child.options), 'success')
  assert.deepEqual(subagentCounts, [0, 0])
})

test('injects the frozen project context right after system, before history', async () => {
  // 请求里的 messages 数组会被循环继续追加，必须在调用当时拷一份。
  const snapshots = []
  stubChatCompletion((_callNumber, input) => {
    snapshots.push(input.messages.map((message) => ({ role: message.role, content: message.content })))
    return reply({ content: 'done' })
  })
  const { options } = baseOptions({
    projectContext: '[App note] this project: root=/tmp/demo',
    priorMessages: [
      { role: 'user', content: 'earlier turn' },
      { role: 'assistant', content: 'earlier answer' },
    ],
  })
  assert.equal(await runLocalAgentLoop(options), 'success')
  const sent = snapshots[0]
  // 固定头：system → 项目上下文 → 历史 → 本轮 user。任何一轮的顺序都必须是这个。
  assert.equal(sent[0].role, 'system')
  assert.equal(sent[1].content, '[App note] this project: root=/tmp/demo')
  assert.equal(sent[2].content, 'earlier turn')
  assert.equal(sent[3].content, 'earlier answer')
  assert.equal(sent.at(-1).content, 'user')
})

test('context compression replaces the whole history with a handoff brief', async () => {
  const SUMMARY_MODEL = { ...TEST_MODEL, id: 'm2', model: 'summary-model' }
  const snapshots = []
  stubChatCompletion((callNumber, input) => {
    if (input.model.model === 'summary-model') return reply({ content: 'SUMMARY OF EARLIER WORK' })
    snapshots.push(input.messages.map((message) => ({ role: message.role, content: message.content })))
    if (callNumber <= 2) return reply({ toolCalls: [{ id: `c${callNumber}`, name: 'app_git_diff', arguments: '{}' }], usage: { inputTokens: 9000, outputTokens: 10 } })
    return reply({ content: 'done', usage: { inputTokens: 9000, outputTokens: 10 } })
  })
  // 压缩是全丢掉：字节额度要在压缩成功后归零，张数账本不动（防递归仍按 run 累计）。
  const imageBudget = { usedCount: 3, usedBytes: 5 * 1024 * 1024, screenshotCount: 0, screenshotBytes: 0 }
  const { journaled, options } = baseOptions({
    projectContext: '[App note] root=/tmp/demo',
    model: { ...TEST_MODEL, contextWindow: 10000 },
    compression: { thresholdPercent: 0, model: SUMMARY_MODEL },
    imageBudget,
    // 每条 800 字符：历史够长才会触发交接式压缩。
    priorMessages: Array.from({ length: 12 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', content: `old message ${index} ${'x'.repeat(800)}` })),
  })
  await runLocalAgentLoop(options)
  assert.equal(imageBudget.usedBytes, 0, 'compaction must return the byte budget')
  assert.equal(imageBudget.usedCount, 3, 'the per-run image count stays cumulative')
  const compressed = journaled.find((entry) => entry.type === 'context.compress')
  assert.ok(compressed, 'compression should run')
  assert.equal(compressed.data.handoff, true)
  const last = snapshots.at(-1)
  // 固定前缀（system + 项目上下文）原样留在原位，其余历史只剩摘要 + 一条续接提示。
  assert.equal(last[0].role, 'system')
  assert.equal(last[1].content, '[App note] root=/tmp/demo')
  assert.ok(last[2].content.includes('SUMMARY OF EARLIER WORK'))
  assert.equal(last[3].role, 'user')
  assert.equal(last.length, 4)
  assert.ok(!last.some((message) => message.content.includes('old message')), 'history must be dropped, not carried into the tail')
})
