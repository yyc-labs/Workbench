import type { Page } from 'playwright-core'
import type { BrowserRunOp } from './protocol'

const ACTION_TIMEOUT_MS = 8_000
const DEFAULT_WAIT_MS = 10_000

/**
 * 受信脚本能调用的全部能力：只能作用于「当前这一个 Page」，没有 BrowserContext、
 * 其它标签、原始 CDP、下载或任意文件访问；goto 走宿主注入的 URL 策略。
 */
export function createBrowserRunFacade(input: { page: Page; navigate: (url: string) => Promise<void> }) {
  const { page, navigate } = input
  const locator = (selector: string) => page.locator(selector).first()

  async function handle(op: BrowserRunOp, args: unknown[]): Promise<unknown> {
    switch (op) {
      case 'goto':
        await navigate(String(args[0] ?? ''))
        return page.url()
      case 'click':
        await locator(String(args[0] ?? '')).click({ timeout: ACTION_TIMEOUT_MS })
        return true
      case 'fill':
        await locator(String(args[0] ?? '')).fill(String(args[1] ?? ''), { timeout: ACTION_TIMEOUT_MS })
        return true
      case 'press':
        await page.keyboard.press(String(args[0] ?? ''))
        return true
      case 'select': {
        const values = Array.isArray(args[1]) ? (args[1] as unknown[]).map((item) => String(item)) : [String(args[1] ?? '')]
        await locator(String(args[0] ?? '')).selectOption(values, { timeout: ACTION_TIMEOUT_MS })
        return true
      }
      case 'hover':
        await locator(String(args[0] ?? '')).hover({ timeout: ACTION_TIMEOUT_MS })
        return true
      case 'scroll': {
        const direction = String(args[0] ?? 'down')
        const amount = Number.isFinite(Number(args[1])) ? Math.max(50, Math.min(10_000, Number(args[1]))) : 600
        if (direction === 'top') await page.evaluate(() => window.scrollTo(0, 0))
        else if (direction === 'bottom') await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
        else await page.evaluate((delta) => window.scrollBy(0, delta), direction === 'up' ? -amount : amount)
        return true
      }
      case 'waitForText': {
        const timeout = Math.min(30_000, Math.max(500, Number(args[1]) || DEFAULT_WAIT_MS))
        await page
          .getByText(String(args[0] ?? ''), { exact: false })
          .first()
          .waitFor({ state: 'visible', timeout })
        return true
      }
      case 'waitForSelector': {
        const timeout = Math.min(30_000, Math.max(500, Number(args[1]) || DEFAULT_WAIT_MS))
        await locator(String(args[0] ?? '')).waitFor({ state: 'visible', timeout })
        return true
      }
      case 'text':
        return locator(String(args[0] ?? '')).innerText({ timeout: ACTION_TIMEOUT_MS })
      case 'title':
        return page.title()
      case 'url':
        return page.url()
      case 'screenshot': {
        const buffer = await page.screenshot({ fullPage: false, animations: 'disabled', timeout: 15_000 })
        return { base64: buffer.toString('base64'), mimeType: 'image/png' }
      }
      default:
        throw new Error(`Unsupported browser_run op: ${String(op)}`)
    }
  }

  return { handle }
}
