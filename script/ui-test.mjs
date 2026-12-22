#!/usr/bin/env node
/**
 * Workbench 仓库内 UI 测试脚本：直连正在运行的 Workbench（开发版/安装版）自身 loopback CDP，
 * 查看页面列表、截图、执行 JS、点击/输入/按键等，不依赖任何外部 MCP，也不会启动新的 Chrome。
 *
 * 前置条件：
 * - Workbench 已运行（`npm run dev` 或已安装的桌面端），且内置 Agent 浏览器开关处于开启状态
 *   （默认开启；应用启动时以 `remote-debugging-port=0` 开随机端口，真实端口写入
 *   `<userData>/DevToolsActivePort`，Windows 一般为 `%APPDATA%/workbench/DevToolsActivePort`）。
 * - 也可通过 `--port <port>` 或环境变量 `WORKBENCH_CDP_PORT` 直接指定端口。
 *
 * 用法：
 *   node script/ui-test.mjs <command> [args] [options]
 *   npm run ui:test -- <command> [args] [options]
 *
 * Commands：
 *   pages                             列出当前所有 CDP 页面
 *   screenshot [outPath]              截主窗口（或 `--url` 命中的页面）截图，默认写 tmps/ui-test-<时间>.png
 *   eval <expression>                 在页面内求值并打印结果（如 `document.title`）
 *   click <selector>                  点击首个匹配元素
 *   fill <selector> <value>           填充输入框/textarea
 *   text <selector>                   打印首个匹配元素的 innerText
 *   hover <selector>                  悬停首个匹配元素
 *   type <text>                       向当前焦点键入文本
 *   press <key>                       发送按键（Playwright 键名，如 Enter / Control+J）
 *   wait <ms>                         等待指定毫秒
 *
 * Options：
 *   --port <port>        直接指定 CDP 端口（默认读取 DevToolsActivePort）
 *   --url <substring>    选择 URL 包含该子串的页面（默认选主窗口 React 页）
 *   --out <path>         screenshot 输出路径（等价于位置参数 outPath）
 *   --full               screenshot 截整页
 *   --timeout <ms>       元素操作超时，默认 5000
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'

const DEFAULT_TIMEOUT_MS = 5000
const DEV_SERVER_HOST_PATTERN = /^https?:\/\/(?:localhost|127\.0\.0\.1):\d+/i

function printUsage() {
  const source = readFileSync(new URL(import.meta.url), 'utf8')
  const header = source.slice(source.indexOf('/**'), source.indexOf('*/') + 2)
  console.log(header.replace(/^\/\*\*|\*\/$/gm, '').replace(/^ \* ?/gm, ''))
}

function parseArgs(argv) {
  const options = { port: process.env.WORKBENCH_CDP_PORT || null, url: null, out: null, full: false, timeout: DEFAULT_TIMEOUT_MS }
  const positional = []
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') {
      printUsage()
      process.exit(0)
    }
    if (arg === '--port' || arg === '--url' || arg === '--out' || arg === '--timeout') {
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`缺少 ${arg} 的参数值`)
      index += 1
      if (arg === '--port') options.port = value
      else if (arg === '--url') options.url = value
      else if (arg === '--out') options.out = value
      else options.timeout = parsePositiveInt(value, arg)
      continue
    }
    if (arg.startsWith('--port=')) {
      options.port = arg.slice('--port='.length)
      continue
    }
    if (arg.startsWith('--url=')) {
      options.url = arg.slice('--url='.length)
      continue
    }
    if (arg.startsWith('--out=')) {
      options.out = arg.slice('--out='.length)
      continue
    }
    if (arg.startsWith('--timeout=')) {
      options.timeout = parsePositiveInt(arg.slice('--timeout='.length), '--timeout')
      continue
    }
    if (arg === '--full') {
      options.full = true
      continue
    }
    positional.push(arg)
  }
  return { options, positional }
}

function parsePositiveInt(raw, flag) {
  const value = Number.parseInt(raw, 10)
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${flag} 需要正整数，收到 ${raw}`)
  return value
}

function userDataDirectories() {
  const home = os.homedir()
  const appNames = ['workbench', 'Workbench']
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    return appNames.map((name) => path.join(appData, name))
  }
  if (process.platform === 'darwin') {
    return appNames.map((name) => path.join(home, 'Library', 'Application Support', name))
  }
  const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  return appNames.map((name) => path.join(configHome, name))
}

function resolveCdpPort(explicitPort) {
  if (explicitPort) {
    const port = Number.parseInt(explicitPort, 10)
    if (!Number.isFinite(port) || port <= 0) throw new Error(`无效的 CDP 端口：${explicitPort}`)
    return { port, source: '启动参数/环境变量' }
  }
  for (const dir of userDataDirectories()) {
    const file = path.join(dir, 'DevToolsActivePort')
    if (!existsSync(file)) continue
    const port = Number.parseInt(readFileSync(file, 'utf8').split(/\r?\n/)[0]?.trim() ?? '', 10)
    if (Number.isFinite(port) && port > 0) return { port, source: file }
  }
  throw new Error('未找到 Workbench CDP 端口：请先启动 Workbench（npm run dev 或安装版），并确认设置中的内置 Agent 浏览器开关开启；也可用 --port <端口> 指定。')
}

async function isEmbeddedBrowserPage(page) {
  try {
    return await page.evaluate(() => typeof globalThis.__wbBrowserTabId === 'string' && globalThis.__wbBrowserTabId.length > 0)
  } catch {
    return false
  }
}

function isMainAppUrl(url) {
  if (DEV_SERVER_HOST_PATTERN.test(url) && !url.includes('#')) return true
  const normalized = url.replace(/\\/g, '/')
  return normalized.includes('/out/renderer/index.html') && !normalized.includes('#')
}

async function selectPage(pages, urlMatch) {
  const usable = pages.filter((page) => !page.url().startsWith('devtools://'))
  if (usable.length === 0) throw new Error('没有可用页面（应用可能尚未创建窗口）。')
  if (urlMatch) {
    const matched = usable.find((page) => page.url().includes(urlMatch))
    if (!matched) throw new Error(`没有 URL 包含 "${urlMatch}" 的页面。当前页面：\n${usable.map((page) => `  - ${page.url()}`).join('\n')}`)
    return matched
  }
  for (const page of usable) {
    if (isMainAppUrl(page.url()) && !(await isEmbeddedBrowserPage(page))) return page
  }
  for (const page of usable) {
    if (!(await isEmbeddedBrowserPage(page))) return page
  }
  return usable[0]
}

function formatResult(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return 'undefined'
  return JSON.stringify(value, null, 2) ?? String(value)
}

function defaultScreenshotPath() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return path.join(process.cwd(), 'tmps', `ui-test-${stamp}.png`)
}

async function runCommand(page, positional, options, pages) {
  const [command, ...args] = positional
  switch (command) {
    case 'pages': {
      for (const [index, item] of pages.entries()) {
        const embedded = await isEmbeddedBrowserPage(item)
        const marker = item === page ? ' ← 当前目标' : ''
        console.log(`${index + 1}. ${item.url()}${embedded ? ' [内嵌浏览器页]' : ''}${marker}`)
      }
      return
    }
    case 'screenshot': {
      const out = path.resolve(options.out || args[0] || defaultScreenshotPath())
      mkdirSync(path.dirname(out), { recursive: true })
      await page.screenshot({ path: out, fullPage: options.full })
      console.log(out)
      return
    }
    case 'eval': {
      const expression = args.join(' ').trim()
      if (!expression) throw new Error('eval 需要表达式，例如：node script/ui-test.mjs eval "document.title"')
      const result = await page.evaluate(expression)
      console.log(formatResult(result))
      return
    }
    case 'click': {
      const selector = args[0]
      if (!selector) throw new Error('click 需要选择器')
      await page.locator(selector).first().click({ timeout: options.timeout })
      return
    }
    case 'fill': {
      const [selector, ...valueParts] = args
      if (!selector || valueParts.length === 0) throw new Error('fill 需要选择器与文本')
      await page.locator(selector).first().fill(valueParts.join(' '), { timeout: options.timeout })
      return
    }
    case 'text': {
      const selector = args[0]
      if (!selector) throw new Error('text 需要选择器')
      console.log(await page.locator(selector).first().innerText({ timeout: options.timeout }))
      return
    }
    case 'hover': {
      const selector = args[0]
      if (!selector) throw new Error('hover 需要选择器')
      await page.locator(selector).first().hover({ timeout: options.timeout })
      return
    }
    case 'type': {
      const text = args.join(' ')
      if (!text) throw new Error('type 需要文本')
      await page.keyboard.type(text)
      return
    }
    case 'press': {
      const key = args[0]
      if (!key) throw new Error('press 需要按键名')
      await page.keyboard.press(key)
      return
    }
    case 'wait': {
      const ms = parsePositiveInt(args[0] ?? '', 'wait')
      await page.waitForTimeout(ms)
      return
    }
    default:
      throw new Error(`未知命令：${command ?? '(空)'}。使用 --help 查看用法。`)
  }
}

async function main() {
  const { options, positional } = parseArgs(process.argv.slice(2))
  if (positional.length === 0) {
    printUsage()
    process.exit(1)
  }
  const { port, source } = resolveCdpPort(options.port)
  const endpoint = `http://127.0.0.1:${port}`
  let browser
  try {
    // noDefaults：避免 Playwright 接管默认 context 并改写下载 delegate。
    browser = await chromium.connectOverCDP(endpoint, { timeout: 5000, noDefaults: true })
  } catch (error) {
    throw new Error(`无法连接 Workbench CDP（${endpoint}，端口来源：${source}）：${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    const pages = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter((item) => !item.isClosed())
    const page = await selectPage(pages, options.url)
    await runCommand(page, positional, options, pages)
  } finally {
    await browser.close().catch(() => undefined)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
