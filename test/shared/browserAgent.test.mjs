import assert from 'node:assert/strict'
import test from 'node:test'

import { loadTsModule } from '../helpers/load-ts-module.mjs'

const { evaluateBrowserNavigation, isHtmlFilePath, isRestorableBrowserTabUrl, normalizeOriginRule, originMatchesRule, parseHttpUrl } = loadTsModule('src/core/shared/browserAgent/urlPolicy.ts')
const { DEFAULT_LOCAL_AGENT_BROWSER_CONFIG, normalizeLocalAgentBrowserConfig, normalizeLocalAgentBrowserProfileName } = loadTsModule('src/core/shared/browserAgent/types.ts')
const { serializeBrowserSnapshot } = loadTsModule('src/core/electron/main/browser-agent/snapshot-serialize.ts')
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

test('browser config normalization clamps numbers and sanitizes the profile name', () => {
  const config = normalizeLocalAgentBrowserConfig({
    enabled: true,
    headless: false,
    profileName: '../../escape',
    allowedOrigins: ['a.com', 'a.com', '  b.com  ', 42],
    maxTabsPerThread: 999,
    idleCloseMinutes: -5,
    screenshotFormat: 'webp',
    screenshotQuality: 200,
    evalEnabled: 'yes',
  })
  assert.equal(config.enabled, true)
  assert.equal(config.headless, false)
  assert.equal(config.profileName, DEFAULT_LOCAL_AGENT_BROWSER_CONFIG.profileName)
  assert.deepEqual(config.allowedOrigins, ['a.com', 'b.com'])
  assert.equal(config.maxTabsPerThread, 20)
  assert.equal(config.idleCloseMinutes, 0)
  assert.equal(config.screenshotFormat, 'jpeg')
  assert.equal(config.screenshotQuality, 95)
  assert.equal(config.evalEnabled, false)
  assert.equal(normalizeLocalAgentBrowserProfileName('team-a'), 'team-a')
  assert.equal(normalizeLocalAgentBrowserProfileName('bad name'), 'default')
})

test('snapshot serializer keeps refs and caps output length', () => {
  const payload = {
    url: 'https://example.com/login',
    title: 'Login',
    nodes: [
      { role: 'heading', name: 'Sign in', depth: 0 },
      { role: 'textbox', name: 'Email', depth: 1, ref: 'e1', placeholder: 'you@example.com' },
      { role: 'textbox', name: 'Password', depth: 1, ref: 'e2', value: '••••••' },
      { role: 'button', name: 'Continue', depth: 1, ref: 'e3', disabled: true },
    ],
    truncated: false,
  }
  const result = serializeBrowserSnapshot(payload)
  assert.match(result.text, /URL: https:\/\/example.com\/login/)
  assert.match(result.text, /- textbox "Email" \[e1\] placeholder="you@example.com"/)
  assert.match(result.text, /- button "Continue" \[e3\] disabled/)
  assert.match(result.text, /••••••/)
  assert.equal(result.truncated, false)

  const big = serializeBrowserSnapshot({ ...payload, nodes: Array.from({ length: 200 }, (_, index) => ({ role: 'text', name: `line ${index}`, depth: 0 })) }, 400)
  assert.equal(big.truncated, true)
  assert.ok(big.text.length <= 620)
})

test('browser descriptors and specs stay in sync', () => {
  const descriptors = new Map(LOCAL_AGENT_TOOL_DESCRIPTORS.map((descriptor) => [descriptor.name, descriptor]))
  const specs = new Map(LOCAL_AGENT_TOOL_SPECS.map((spec) => [spec.name, spec]))
  for (const [name, spec] of specs) {
    if (name.startsWith('browser_')) assert.ok(descriptors.has(name), `missing descriptor: ${name}`)
    if (name === 'browser_screenshot') assert.equal(spec.requiresVision, true)
  }
  for (const name of ['browser_eval', 'browser_download']) {
    assert.equal(descriptors.get(name)?.available, false)
    assert.equal(specs.has(name), false)
  }
  assert.equal(isHtmlFilePath('demo/index.html'), true)
  assert.equal(isHtmlFilePath('demo/index.htm'), true)
  assert.equal(isHtmlFilePath('demo/index.js'), false)
})
