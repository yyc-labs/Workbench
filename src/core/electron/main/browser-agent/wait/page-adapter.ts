import type { Locator, Page } from 'playwright-core'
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
        return await page.evaluate(() => ({
          width: window.innerWidth,
          height: window.innerHeight,
          dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
          outerWidth: window.outerWidth,
          outerHeight: window.outerHeight,
        }))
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
    elementState: async (target: WaitTarget, state: WaitElementState): Promise<{ matched: boolean; reason?: UnmatchedReason; detail?: string }> => {
      // 同一目标常同时命中「弹层里的可见副本」与「模板里的隐藏副本」，
      // 只判 first() 会把「屏幕上明明看得见」报成 not_visible 直到超时。
      const all = resolver.locateAll(target)
      const count = await all.count().catch(() => 0)
      const missingReason: UnmatchedReason = target.ref ? 'ref_lost' : 'not_found'
      const matches = async (): Promise<Locator[]> => (count > 0 ? await all.all().catch(() => []) : [])
      const countTrue = async (probe: (one: Locator) => Promise<boolean>): Promise<number> => {
        let hits = 0
        for (const one of await matches()) {
          if (await probe(one).catch(() => false)) hits += 1
        }
        return hits
      }
      switch (state) {
        case 'attached':
          return count > 0 ? { matched: true } : { matched: false, reason: missingReason }
        case 'detached':
          return count === 0 ? { matched: true } : { matched: false, detail: `${count} match(es) still attached` }
        case 'visible': {
          if (count === 0) return { matched: false, reason: missingReason }
          const visible = await countTrue((one) => one.isVisible())
          return visible > 0 ? { matched: true } : { matched: false, reason: 'not_visible', detail: `${count} match(es), 0 visible` }
        }
        case 'hidden': {
          // hidden = 不可见（含 detached / ref 失效）；多匹配时要求全部不可见。
          if (count === 0) return { matched: true }
          const visible = await countTrue((one) => one.isVisible())
          return visible > 0 ? { matched: false, reason: 'not_visible', detail: `${visible} of ${count} match(es) still visible` } : { matched: true }
        }
        case 'enabled': {
          if (count === 0) return { matched: false, reason: missingReason }
          const enabled = await countTrue((one) => one.isEnabled())
          return enabled > 0 ? { matched: true } : { matched: false, reason: 'not_enabled', detail: `${count} match(es), 0 enabled` }
        }
        case 'disabled': {
          if (count === 0) return { matched: false, reason: missingReason }
          const enabled = await countTrue((one) => one.isEnabled())
          return enabled > 0 ? { matched: false, reason: 'not_enabled', detail: `${enabled} of ${count} match(es) enabled` } : { matched: true }
        }
      }
    },
  }
}
