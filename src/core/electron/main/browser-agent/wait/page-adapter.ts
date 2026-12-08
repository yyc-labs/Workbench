import type { Page } from 'playwright-core'
import type { TargetResolver } from './target-resolver'
import type { UnmatchedReason, WaitElementState, WaitPage, WaitTarget } from './types'

export interface WaitPageBinding {
  page: Page
  resolver: TargetResolver
}

const QUICK_TIMEOUT_MS = 1_000

/** 真实 Page → WaitPage 的唯一绑定层；条件与管理器只依赖抽象。 */
export function createWaitPage(binding: WaitPageBinding): WaitPage {
  const { page, resolver } = binding
  return {
    isClosed: () => page.isClosed(),
    url: () => page.url(),
    title: () => page.title().catch(() => ''),
    visibility: async () => {
      try {
        return await page.evaluate(() => document.visibilityState)
      } catch {
        return 'visible'
      }
    },
    viewport: async () => {
      try {
        return await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))
      } catch {
        return null
      }
    },
    readyState: async () => {
      try {
        return await page.evaluate(() => document.readyState)
      } catch {
        return 'loading'
      }
    },
    readText: async (target?: WaitTarget) => {
      if (!target) {
        try {
          return { exists: true, text: await page.evaluate(() => document.body?.innerText ?? '') }
        } catch {
          return null
        }
      }
      const locator = resolver.locate(target)
      try {
        if ((await locator.count()) === 0) return { exists: false, text: '' }
        const text = await locator.innerText({ timeout: QUICK_TIMEOUT_MS }).catch(() => locator.textContent({ timeout: QUICK_TIMEOUT_MS }))
        return { exists: true, text: text ?? '' }
      } catch {
        return { exists: false, text: '' }
      }
    },
    elementState: async (target: WaitTarget, state: WaitElementState): Promise<{ matched: boolean; reason?: UnmatchedReason }> => {
      const locator = resolver.locate(target)
      const count = await locator.count().catch(() => 0)
      const missingReason: UnmatchedReason = target.ref ? 'ref_lost' : 'not_found'
      switch (state) {
        case 'attached':
          return count > 0 ? { matched: true } : { matched: false, reason: missingReason }
        case 'detached':
          return count === 0 ? { matched: true } : { matched: false }
        case 'visible': {
          if (count === 0) return { matched: false, reason: missingReason }
          return (await locator.isVisible().catch(() => false)) ? { matched: true } : { matched: false, reason: 'not_visible' }
        }
        case 'hidden': {
          // hidden = 不可见（含 detached / ref 失效）。
          if (count === 0) return { matched: true }
          return (await locator.isVisible().catch(() => false)) ? { matched: false, reason: 'not_visible' } : { matched: true }
        }
        case 'enabled': {
          if (count === 0) return { matched: false, reason: missingReason }
          return (await locator.isEnabled().catch(() => true)) ? { matched: true } : { matched: false, reason: 'not_enabled' }
        }
        case 'disabled': {
          if (count === 0) return { matched: false, reason: missingReason }
          return (await locator.isEnabled().catch(() => true)) ? { matched: false, reason: 'not_enabled' } : { matched: true }
        }
      }
    },
  }
}
