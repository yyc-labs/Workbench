import assert from 'node:assert/strict'
import Module from 'node:module'
import test, { after } from 'node:test'

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const ELECTRON_UA = `${CHROME_UA} Electron/42.0.0`
const APP_ELECTRON_UA = CHROME_UA.replace('(KHTML, like Gecko) ', '(KHTML, like Gecko) Workbench/1.0.1 ') + ' Electron/42.0.0'

const electronStub = {
  app: {
    userAgentFallback: APP_ELECTRON_UA,
    isReady: () => false,
  },
}

const originalModuleLoad = Module._load
Module._load = function loadWithElectronStub(request, parent, isMain) {
  if (request === 'electron') return electronStub
  return originalModuleLoad.call(this, request, parent, isMain)
}
after(() => {
  Module._load = originalModuleLoad
})

const { loadTsModule } = await import('../helpers/load-ts-module.mjs')
const { cleanElectronUserAgent, getBrowserUserAgentIdentity, initializeBrowserProcessUserAgent, installBrowserUserAgentPolicy, isGoogleAuthUrl, stripAppToken, stripElectronToken } = loadTsModule('src/core/electron/main/browser-panel/browser-user-agent.ts')

test('stripAppToken / stripElectronToken / cleanElectronUserAgent 对齐 Orca 身份剥离', () => {
  assert.equal(stripElectronToken(APP_ELECTRON_UA), `${CHROME_UA.replace('(KHTML, like Gecko) ', '(KHTML, like Gecko) Workbench/1.0.1 ')}`)
  assert.equal(stripAppToken(APP_ELECTRON_UA), ELECTRON_UA)
  assert.equal(cleanElectronUserAgent(APP_ELECTRON_UA), CHROME_UA)
  assert.equal(cleanElectronUserAgent(CHROME_UA), CHROME_UA)
})

test('initializeBrowserProcessUserAgent 在 app ready 前设置 Orca Native 身份（保留 Electron token）', () => {
  const identity = initializeBrowserProcessUserAgent()
  assert.equal(identity.userAgent, ELECTRON_UA)
  assert.equal(identity.electronUserAgent, ELECTRON_UA)
  assert.equal(electronStub.app.userAgentFallback, ELECTRON_UA)
  assert.equal(getBrowserUserAgentIdentity(), identity)
  assert.equal(initializeBrowserProcessUserAgent(), identity)
})

test('installBrowserUserAgentPolicy 默认保留 Electron 原生身份，Google 登录恢复原生身份', () => {
  const registrations = []
  const sessionStub = {
    webRequest: {
      onBeforeSendHeaders: (...args) => registrations.push(args),
    },
  }
  installBrowserUserAgentPolicy(sessionStub)
  assert.equal(registrations.length, 1)
  const listener = registrations[0][1]

  const send = (url, requestHeaders) => {
    let result = null
    listener({ url, requestHeaders }, (response) => {
      result = response.requestHeaders
    })
    return result
  }

  assert.equal(isGoogleAuthUrl('https://accounts.google.com/v3/signin'), true)
  assert.equal(isGoogleAuthUrl('https://www.zhipin.com/web/geek/jobs'), false)

  const zhipinHeaders = send('https://www.zhipin.com/web/geek/jobs?ka=header-jobs', { 'User-Agent': ELECTRON_UA })
  assert.equal(zhipinHeaders['User-Agent'], ELECTRON_UA)

  const appTokenHeaders = send('https://www.zhipin.com/web/geek/jobs', { 'User-Agent': APP_ELECTRON_UA })
  assert.equal(appTokenHeaders['User-Agent'], ELECTRON_UA)

  const googleHeaders = send('https://accounts.google.com/v3/signin', { 'User-Agent': CHROME_UA, 'sec-ch-ua': '"Chromium"' })
  assert.equal(googleHeaders['User-Agent'], ELECTRON_UA)
  assert.equal(googleHeaders['sec-ch-ua'], undefined)
})
