import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { evaluateBrowserNavigation, isHtmlFilePath, isRestorableBrowserTabUrl, normalizeOriginRule, originMatchesRule, parseHttpUrl } = loadTsModule('src/core/shared/browserAgent/urlPolicy.ts')
const { DEFAULT_LOCAL_AGENT_BROWSER_CONFIG, normalizeLocalAgentBrowserConfig } = loadTsModule('src/core/shared/browserAgent/types.ts')
const { createSnapshotStore } = loadTsModule('src/core/electron/main/browser-agent/snapshot-store.ts')
const { buildSnapshotResult, formatSnapshotText } = loadTsModule('src/core/electron/main/browser-agent/snapshot-serialize.ts')
const { LOCAL_AGENT_TOOL_SPECS } = loadTsModule('src/core/electron/main/local-agent/tools/specs.ts')
const { LOCAL_AGENT_TOOL_DESCRIPTORS } = loadTsModule('src/core/shared/localAgent/types.ts')

const LOCAL_POLICY = { allowedOrigins: [], blockedOrigins: [] }

test('http(s) URLs without credentials are accepted', () => {
  assert.equal(parseHttpUrl('https://example.com/a')?.host, 'example.com')
  assert.equal(parseHttpUrl('http://localhost:3000')?.port, '3000')
  assert.equal(parseHttpUrl('file:///C:/secret.html'), null)
  assert.equal(parseHttpUrl('javascript:alert(1)'), null)
  assert.equal(parseHttpUrl('data:text/html,hi'), null)
  assert.equal(parseHttpUrl('https://user:pass@example.com'), null)
  assert.equal(evaluateBrowserNavigation('https://example.com', LOCAL_POLICY).ok, true)
  assert.equal(evaluateBrowserNavigation('file:///tmp/x.html', LOCAL_POLICY).code, 'INVALID_URL')
})

test('browser new-tab pages never count as restored session tabs', () => {
  assert.equal(isRestorableBrowserTabUrl('https://example.com/a'), true)
  assert.equal(isRestorableBrowserTabUrl('file:///C:/demo/index.html'), true)
  assert.equal(isRestorableBrowserTabUrl('about:blank'), false)
  assert.equal(isRestorableBrowserTabUrl('edge://newtab/'), false)
  assert.equal(isRestorableBrowserTabUrl('chrome://new-tab-page'), false)
  assert.equal(isRestorableBrowserTabUrl(''), false)
})

test('origin rules support exact hosts, subdomains and ports', () => {
  const url = new URL('https://docs.example.com:8443/page')
  assert.equal(normalizeOriginRule('https://example.com/'), 'example.com')
  assert.equal(originMatchesRule(url, 'example.com'), false)
  assert.equal(originMatchesRule(url, '*.example.com'), true)
  assert.equal(originMatchesRule(url, 'docs.example.com'), true)
  assert.equal(originMatchesRule(url, 'docs.example.com:8443'), true)
  assert.equal(originMatchesRule(url, 'docs.example.com:9999'), false)
  assert.equal(originMatchesRule(new URL('https://example.com'), '*.example.com'), true)
})

test('blocked origins win over allowed origins', () => {
  const policy = { allowedOrigins: ['example.com', '*.example.com'], blockedOrigins: ['secret.example.com'] }
  assert.equal(evaluateBrowserNavigation('https://docs.example.com', policy).ok, true)
  assert.equal(evaluateBrowserNavigation('https://secret.example.com', policy).code, 'URL_BLOCKED')
  const allowOnly = { allowedOrigins: ['example.com'], blockedOrigins: [] }
  assert.equal(evaluateBrowserNavigation('https://other.com', allowOnly).code, 'URL_BLOCKED')
})

test('browser config normalization clamps numbers and ignores legacy external-browser fields', () => {
  const config = normalizeLocalAgentBrowserConfig({
    enabled: true,
    headless: false,
    profileName: '../../escape',
    allowedOrigins: ['a.com', 'a.com', '  b.com  ', 42],
    approvedOrigins: ['https://example.com', 'example.com'],
    maxTabsPerThread: 999,
    idleCloseMinutes: -5,
    screenshotFormat: 'webp',
    screenshotQuality: 200,
    trustedMode: true,
    evalEnabled: 'yes',
  })
  assert.equal(config.enabled, true)
  assert.equal(config.headless, undefined)
  assert.deepEqual(config.allowedOrigins, ['a.com', 'b.com'])
  assert.deepEqual(config.approvedOrigins, ['https://example.com', 'example.com'])
  assert.equal(config.maxTabsPerThread, 20)
  assert.equal(config.idleCloseMinutes, 0)
  assert.equal(config.screenshotFormat, 'jpeg')
  assert.equal(config.screenshotQuality, 95)
  assert.equal(config.trustedMode, true)
  assert.equal(config.evalEnabled, undefined)
  assert.equal(config.pageScript, true)
  assert.deepEqual(config.runtimeViewport, { width: 1280, height: 800, deviceScaleFactor: 1 })
  assert.deepEqual(config.contentStyles, [])
  assert.equal(DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.trustedMode, false)
  assert.equal(DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.pageScript, true)
})

test('origin content styles are validated and bounded', () => {
  const config = normalizeLocalAgentBrowserConfig({
    contentStyles: [
      { id: 's1', origin: 'https://example.com/path', css: 'body { color: red }', description: 'demo', createdAt: 1 },
      { id: 's2', origin: 'file:///tmp/x.html', css: 'body {}', createdAt: 2 },
      { id: 's1', origin: 'https://other.com', css: 'body {}', createdAt: 3 },
    ],
  })
  assert.equal(config.contentStyles.length, 1)
  assert.equal(config.contentStyles[0].origin, 'https://example.com')
  assert.equal(config.contentStyles[0].description, 'demo')
})

test('snapshot index keeps refs, paths and a character budget', () => {
  const store = createSnapshotStore()
  const payload = {
    url: 'https://example.com/login',
    title: 'Login',
    totalNodes: 10,
    scannedNodes: 10,
    indexedNodes: 4,
    captureTruncated: false,
    nodes: [
      { role: 'heading', name: 'Sign in', depth: 0, visible: true, enabled: true },
      { role: 'textbox', name: 'Email', depth: 1, ref: 'e1', placeholder: 'you@example.com', visible: true, enabled: true },
      { role: 'textbox', name: 'Password', depth: 1, ref: 'e2', value: '••••••', visible: true, enabled: true },
      { role: 'button', name: 'Continue', depth: 1, ref: 'e3', visible: true, enabled: false },
    ],
  }
  const record = store.create({ tabId: 't1', documentEpoch: 0, payload })
  const result = buildSnapshotResult(record, { nodes: record.nodes, documentStale: false })
  const text = formatSnapshotText(result)
  assert.match(text, /URL: https:\/\/example.com\/login/)
  assert.match(text, /\[e1\]/)
  assert.match(text, /••••••/)
  assert.match(text, /disabled/)
  assert.equal(result.snapshotId, record.id)
  assert.equal(result.nodes.length, 4)
  assert.equal(store.latest('t1')?.id, record.id)

  const bigPayload = { ...payload, nodes: Array.from({ length: 200 }, (_, index) => ({ role: 'text', text: `line ${index} ${'x'.repeat(200)}`, depth: 0, visible: true, enabled: true })) }
  const bigRecord = store.create({ tabId: 't2', documentEpoch: 0, payload: bigPayload })
  const big = buildSnapshotResult(bigRecord, { nodes: bigRecord.nodes, documentStale: false, maxChars: 2000 })
  assert.ok(big.nodes.length < 200)
  assert.equal(big.fieldTruncated, true)
})

test('browser descriptors and specs stay in sync', () => {
  const descriptors = new Map(LOCAL_AGENT_TOOL_DESCRIPTORS.map((descriptor) => [descriptor.name, descriptor]))
  const specs = new Map(LOCAL_AGENT_TOOL_SPECS.map((spec) => [spec.name, spec]))
  for (const [name, spec] of specs) {
    if (name.startsWith('browser_')) assert.ok(descriptors.has(name), `missing descriptor: ${name}`)
    if (name === 'browser_screenshot') assert.equal(spec.requiresVision, true)
  }
  for (const name of ['browser_download']) {
    assert.equal(descriptors.get(name)?.available, false)
    assert.equal(specs.has(name), false)
  }
  assert.equal(descriptors.get('browser_evaluate')?.available, true)
  assert.ok(specs.has('browser_evaluate'))
  assert.ok(specs.has('browser_inject_css'))
  assert.equal(descriptors.get('browser_wait_for')?.classic, undefined)
  assert.equal(isHtmlFilePath('demo/index.html'), true)
  assert.equal(isHtmlFilePath('demo/index.htm'), true)
  assert.equal(isHtmlFilePath('demo/index.js'), false)
})

test('presentation fit scale keeps the agent layout size and never upscales', () => {
  const { presentationFitScale } = loadTsModule('src/core/electron/main/browser-runtime/viewport.ts')
  assert.equal(presentationFitScale({ width: 1280, height: 800 }, { width: 1280, height: 800 }), 1)
  // 面板更窄：按较紧的一边等比缩小，布局尺寸不变。
  assert.equal(presentationFitScale({ width: 1280, height: 800 }, { width: 900, height: 600 }), 900 / 1280)
  assert.equal(presentationFitScale({ width: 1280, height: 800 }, { width: 900, height: 480 }), 480 / 800)
  // 面板比视口大：不放大（糊），布局仍是 1280×800。
  assert.equal(presentationFitScale({ width: 1280, height: 800 }, { width: 1920, height: 1080 }), 1)
  // 无效输入回 1，调用方据此走降级路径。
  assert.equal(presentationFitScale({ width: 1280, height: 800 }, { width: 0, height: 0 }), 1)
  assert.equal(presentationFitScale({ width: 0, height: 0 }, { width: 900, height: 600 }), 1)
})
