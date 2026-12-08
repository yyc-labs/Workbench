import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const wait = loadTsModule('src/core/electron/main/browser-agent/wait/index.ts')
const { createActionMarkerStore } = loadTsModule('src/core/electron/main/browser-agent/action-markers.ts')
const { assessEvaluateRisk } = loadTsModule('src/core/electron/main/browser-agent/evaluate/risk.ts')
const { buildEvaluateExpression, isFunctionExpression } = loadTsModule('src/core/electron/main/browser-agent/evaluate/serializer.ts')

function makePage(overrides = {}) {
  return {
    isClosed: () => false,
    url: () => 'https://example.com/',
    title: async () => 'Example',
    visibility: async () => 'visible',
    viewport: async () => ({ width: 1280, height: 800 }),
    readyState: async () => 'complete',
    readText: async () => ({ exists: true, text: 'hello world' }),
    elementState: async () => ({ matched: false, reason: 'not_visible' }),
    ...overrides,
  }
}

function makeActivity(overrides = {}) {
  const snapshot = {
    domVersion: 1,
    lastDomChangeAt: Date.now() - 5_000,
    networkPending: 0,
    lastNetworkActivityAt: Date.now() - 5_000,
    excludedPersistentCount: 0,
    websocketOpenCount: 0,
    lastWebsocketFrameAt: null,
    responses: [],
    downloads: [],
    popups: [],
    bufferSince: Date.now() - 5_000,
    pageClosed: false,
    documentEpoch: 0,
    ...overrides,
  }
  return { snapshot: () => snapshot, onActivity: () => () => {} }
}

function makeMarker(overrides = {}) {
  return {
    actionId: 'a1',
    tabId: 'tab-1',
    createdAt: Date.now(),
    urlBefore: 'https://example.com/',
    bodyTextBaseline: '0:',
    textBaselines: {},
    responseSeq: 0,
    popupAttemptSeq: 0,
    downloadSeq: 0,
    ...overrides,
  }
}

test('restricted glob: * stays inside a segment, ** crosses', () => {
  assert.equal(wait.globMatches('https://example.com/**', 'https://example.com/a/b'), true)
  assert.equal(wait.globMatches('https://example.com/*', 'https://example.com/a/b'), false)
  assert.equal(wait.globMatches('*.json', 'report.json'), true)
  assert.throws(() => wait.compileGlob(''))
})

test('wait schema maps legacy parameters and clamps timeouts', () => {
  const legacy = wait.normalizeWaitInput({ text: 'Done', timeoutMs: 999_999 })
  assert.equal(legacy.ok, true)
  assert.equal(legacy.input.timeoutMs, 120_000)
  assert.equal(legacy.input.conditions[0].type, 'text')

  const refWithoutSnapshot = wait.normalizeWaitInput({ ref: 'e1' })
  assert.equal(refWithoutSnapshot.ok, false)

  const refWithSnapshot = wait.normalizeWaitInput({ ref: 'e1', snapshotId: 's1' })
  assert.equal(refWithSnapshot.ok, true)
  assert.deepEqual(refWithSnapshot.input.conditions[0], { type: 'element', target: { ref: 'e1' }, state: 'visible' })

  const empty = wait.normalizeWaitInput({ conditions: [] })
  assert.equal(empty.ok, false)
})

test('text fingerprint catches equal-length replacements', () => {
  assert.notEqual(wait.fingerprintText('aaaa'), wait.fingerprintText('aaab'))
})

test('activity state excludes SSE and slow streaming fetch from pending', () => {
  let now = 1_000
  const state = new wait.PageActivityState({ now: () => now, streamGraceMs: 1_500 })
  const sse = state.beginRequest({ url: 'https://x/stream', method: 'GET', resourceType: 'fetch', at: now })
  state.noteResponse(sse, { status: 200, contentType: 'text/event-stream', at: now })
  now += 100
  let snapshot = state.snapshot()
  assert.equal(snapshot.networkPending, 0)
  assert.equal(snapshot.excludedPersistentCount, 1)

  const slow = state.beginRequest({ url: 'https://x/slow', method: 'GET', resourceType: 'fetch', at: now })
  state.noteResponse(slow, { status: 200, contentType: 'application/json', at: now })
  now += 1_600
  snapshot = state.snapshot()
  assert.equal(snapshot.networkPending, 0)
  assert.equal(snapshot.excludedPersistentCount, 2)

  const normal = state.beginRequest({ url: 'https://x/data', method: 'GET', resourceType: 'xhr', at: now })
  snapshot = state.snapshot()
  assert.equal(snapshot.networkPending, 1)
  state.finishRequest(normal, { at: now })
  snapshot = state.snapshot()
  assert.equal(snapshot.networkPending, 0)
})

test('action marker store expires and caps per tab', () => {
  let now = 0
  const store = createActionMarkerStore({ now: () => now, ttlMs: 100, maxPerTab: 2 })
  store.save(makeMarker({ actionId: 'a1', createdAt: 0 }))
  store.save(makeMarker({ actionId: 'a2', createdAt: 0 }))
  store.save(makeMarker({ actionId: 'a3', createdAt: 0 }))
  assert.equal(store.latest('tab-1').actionId, 'a3')
  assert.equal(store.get('tab-1', 'a1'), null)
  now = 200
  assert.equal(store.latest('tab-1'), null)
})

test('runWait settles immediately when an element condition is satisfied', async () => {
  const result = await wait.runWait({ conditions: [{ type: 'element', target: { selector: '#ok' }, state: 'visible' }], match: 'all', timeoutMs: 1_000, includeTail: true }, { page: makePage({ elementState: async () => ({ matched: true }) }), activity: makeActivity(), tabId: 'tab-1' })
  assert.equal(result.status, 'satisfied')
  assert.equal(result.settled, true)
  assert.equal(result.observed.viewport.width, 1_280)
  assert.equal(result.observed.text.tail, 'hello world')
})

test('requireActivity without changes ends as condition_unreachable (no_activity)', async () => {
  const result = await wait.runWait({ conditions: [{ type: 'textStable', stableMs: 100, requireActivity: true, startTimeoutMs: 100 }], match: 'all', timeoutMs: 2_000, includeTail: false }, { page: makePage(), activity: makeActivity(), tabId: 'tab-1' })
  assert.equal(result.status, 'condition_unreachable')
  assert.ok(result.unmatched.some((entry) => entry.includes('no_activity')))
  assert.ok(result.elapsedMs < 2_000)
})

test('unmet conditions report a real deadline timeout', async () => {
  const result = await wait.runWait({ conditions: [{ type: 'element', target: { selector: '#missing' }, state: 'visible' }], match: 'all', timeoutMs: 250, includeTail: false }, { page: makePage(), activity: makeActivity(), tabId: 'tab-1' })
  assert.equal(result.status, 'timeout')
  assert.equal(result.finishReason, 'deadline')
  assert.ok(result.elapsedMs >= 250)
})

test('aborted signal settles as aborted without waiting', async () => {
  const controller = new AbortController()
  controller.abort()
  const result = await wait.runWait({ conditions: [{ type: 'networkQuiet', quietMs: 800 }], match: 'all', timeoutMs: 10_000, includeTail: false }, { page: makePage(), activity: makeActivity(), tabId: 'tab-1', signal: controller.signal })
  assert.equal(result.status, 'aborted')
})

test('suppressed popup ends the wait immediately with popup_suppressed', async () => {
  const result = await wait.runWait(
    { conditions: [{ type: 'popup' }], match: 'all', timeoutMs: 5_000, includeTail: false },
    {
      page: makePage(),
      activity: makeActivity({
        popups: [{ status: 'suppressed', openerTabId: 'tab-1', scopeId: 's', reason: 'scope_limit', seq: 1, at: Date.now() }],
      }),
      tabId: 'tab-1',
      marker: makeMarker({ popupAttemptSeq: 0 }),
    },
  )
  assert.equal(result.status, 'condition_unreachable')
  assert.ok(result.unmatched.some((entry) => entry.includes('popup_suppressed')))
})

test('evaluate scripts require a function expression and risk only rises', () => {
  assert.equal(isFunctionExpression('() => 1'), true)
  assert.equal(isFunctionExpression('async () => 1'), true)
  assert.equal(isFunctionExpression('1 + 1'), false)
  assert.equal(assessEvaluateRisk('() => document.body.innerText').level, 2)
  assert.equal(assessEvaluateRisk('() => fetch("/api")').level, 2)
  assert.equal(assessEvaluateRisk('() => document.querySelector("form").submit()').level, 3)
  const expression = buildEvaluateExpression('() => 1', 1_000)
  assert.match(expression, /__wbEvalState/)
  assert.match(expression, /RESULT_NOT_SERIALIZABLE/)
})

test('evaluate executor returns serialized values and blocks while a timed-out async script is still running', async () => {
  const { createEvaluateExecutor } = loadTsModule('src/core/electron/main/browser-agent/evaluate/executor.ts')
  const normalPage = {
    isClosed: () => false,
    evaluate: async () => ({ json: '42' }),
    context: () => ({ newCDPSession: async () => ({ send: async () => undefined }) }),
  }
  const executor = createEvaluateExecutor()
  const ok = await executor.execute({ page: normalPage, script: '() => 42', timeoutMs: 1_000 })
  assert.equal(ok.ok, true)
  assert.equal(ok.result, 42)
  const invalid = await executor.execute({ page: normalPage, script: '1 + 1', timeoutMs: 1_000 })
  assert.equal(invalid.code, 'INVALID_ARGS')

  const stuckPage = {
    isClosed: () => false,
    evaluate: async (expression) => (typeof expression === 'string' ? { __wbEvalTimeout: true } : false),
    context: () => ({ newCDPSession: async () => ({ send: async () => undefined }) }),
  }
  const stuckExecutor = createEvaluateExecutor()
  const timed = await stuckExecutor.execute({ page: stuckPage, script: 'async () => 1', timeoutMs: 1_000 })
  assert.equal(timed.code, 'EVAL_TIMEOUT')
  assert.equal(timed.pageExecutionState, 'timed_out_still_running')
  const busy = await stuckExecutor.execute({ page: stuckPage, script: '() => 2', timeoutMs: 1_000 })
  assert.equal(busy.code, 'EVAL_BUSY')
  stuckExecutor.disposePage(stuckPage)
})

test('sync infinite loop is terminated and the page becomes usable again', async () => {
  const { createEvaluateExecutor } = loadTsModule('src/core/electron/main/browser-agent/evaluate/executor.ts')
  let looping = 1
  const page = {
    isClosed: () => false,
    evaluate: async (expression) => {
      if (typeof expression === 'function') return 1
      if (looping > 0) {
        looping -= 1
        return new Promise(() => {})
      }
      return { json: '1' }
    },
    context: () => ({ newCDPSession: async () => ({ send: async () => undefined, detach: async () => undefined }) }),
  }
  const executor = createEvaluateExecutor()
  const outcome = await executor.execute({ page, script: '() => { while (true) {} }', timeoutMs: 1_000 })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.code, 'EVAL_TERMINATED')
  assert.equal(outcome.pageExecutionState, 'idle')
  const next = await executor.execute({ page, script: '() => 1', timeoutMs: 1_000 })
  assert.equal(next.ok, true)
  assert.equal(next.result, 1)
})

test('terminate path falls back instead of hanging when CDP attach never resolves', async () => {
  const { createEvaluateExecutor } = loadTsModule('src/core/electron/main/browser-agent/evaluate/executor.ts')
  const page = {
    isClosed: () => false,
    evaluate: async () => new Promise(() => {}),
    context: () => ({ newCDPSession: () => new Promise(() => {}) }),
  }
  const executor = createEvaluateExecutor()
  const startedAt = Date.now()
  const outcome = await executor.execute({ page, script: '() => { while (true) {} }', timeoutMs: 1_000 })
  const elapsed = Date.now() - startedAt
  assert.equal(outcome.ok, false)
  assert.equal(outcome.code, 'PAGE_UNRESPONSIVE')
  assert.equal(outcome.pageExecutionState, 'unresponsive')
  assert.ok(elapsed < 6_000, `expected the call to settle, took ${elapsed}ms`)
})

test('textStable treats an untouched empty target as no activity when the marker lacks its baseline', async () => {
  const page = makePage({ readText: async (target) => (target ? { exists: true, text: '' } : { exists: true, text: 'Chat\nSend' }) })
  const marker = makeMarker({ bodyTextBaseline: wait.fingerprintText('Chat\nSend'), textBaselines: {} })
  const result = await wait.runWait({ conditions: [{ type: 'textStable', target: { selector: '#reply' }, stableMs: 100, requireActivity: true, startTimeoutMs: 400 }], match: 'all', timeoutMs: 2_000, includeTail: false }, { page, activity: makeActivity(), tabId: 'tab-1', marker })
  assert.equal(result.status, 'condition_unreachable')
  assert.ok(result.unmatched.some((entry) => entry.includes('no_activity')))
})

test('textStable counts content that arrived between the action and the wait as activity', async () => {
  const page = makePage({ readText: async (target) => (target ? { exists: true, text: 'Fast reply' } : { exists: true, text: 'Chat\nFast reply' }) })
  const marker = makeMarker({ bodyTextBaseline: wait.fingerprintText('Chat\nSend'), textBaselines: {} })
  const result = await wait.runWait({ conditions: [{ type: 'textStable', target: { selector: '#reply' }, stableMs: 100, requireActivity: true, startTimeoutMs: 2_000 }], match: 'all', timeoutMs: 2_000, includeTail: false }, { page, activity: makeActivity(), tabId: 'tab-1', marker })
  assert.equal(result.status, 'satisfied')
})

test('includeTail prefers the text condition target over an element target', async () => {
  const page = makePage({
    readText: async (target) => (target?.selector === '#reply' ? { exists: true, text: 'Reply text' } : { exists: true, text: 'Stop' }),
    elementState: async () => ({ matched: true }),
  })
  const result = await wait.runWait(
    {
      conditions: [
        { type: 'element', target: { selector: '#stop' }, state: 'visible' },
        { type: 'text', target: { selector: '#reply' }, match: 'contains', value: 'Reply' },
      ],
      match: 'any',
      timeoutMs: 1_000,
      includeTail: true,
    },
    { page, activity: makeActivity(), tabId: 'tab-1' },
  )
  assert.equal(result.status, 'satisfied')
  assert.equal(result.observed.text.tail, 'Reply text')
})

test('websocketQuiet still honours quietMs after the socket stops producing frames', async () => {
  const result = await wait.runWait({ conditions: [{ type: 'websocketQuiet', quietMs: 500 }], match: 'all', timeoutMs: 3_000, includeTail: false }, { page: makePage(), activity: makeActivity({ websocketOpenCount: 0, lastWebsocketFrameAt: Date.now() - 200 }), tabId: 'tab-1' })
  assert.equal(result.status, 'satisfied')
  assert.ok(result.elapsedMs >= 300, `quiet short-circuited after ${result.elapsedMs}ms`)
})
