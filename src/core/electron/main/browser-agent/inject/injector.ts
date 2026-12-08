import type { WebContents } from 'electron'
import type { BrowserContentStyle } from '../../../../shared/browserAgent/types'
import { MAX_CONTENT_STYLE_BYTES, normalizeContentStyleOrigin } from '../../../../shared/browserAgent/types'
import { assertStyleBudget, newContentStyleId, StyleStoreError } from './store'

export { StyleStoreError } from './store'

export interface InjectorDeps {
  getWebContents: (tabId: string) => WebContents | null
  getTabUrl: (tabId: string) => string
  isAgentTab: (tabId: string) => boolean
  getContentStyles: () => BrowserContentStyle[]
  updateContentStyles: (styles: BrowserContentStyle[]) => Promise<void> | void
}

export interface CssApplyInput {
  tabId: string
  css: string
  scope: 'tab' | 'origin'
  description?: string
  /** 目标不是 Agent 标签时必须显式声明“用户已批准”（由服务层走审批后传入）。 */
  allowUserTab?: boolean
}

export interface CssRemoveInput {
  tabId: string
  scope?: 'tab' | 'origin'
  styleId?: string
}

export interface CssResult {
  styleId: string
  scope: 'tab' | 'origin'
  origin?: string
  applied: boolean
  removed?: number
}

interface AppliedStyle {
  styleId: string
  scope: 'tab' | 'origin'
  origin: string
  css: string
  key: string | null
}

export class InjectError extends Error {
  constructor(
    public readonly code: 'STYLE_TOO_LARGE' | 'STYLE_LIMIT_REACHED' | 'STYLE_NOT_FOUND' | 'ACTION_FAILED',
    message: string,
  ) {
    super(message)
  }
}

/**
 * 样式注入：`insertCSS(cssOrigin: 'user')` 不受页面 CSP 限制，也不产生 DOM 节点、不污染 domQuiet。
 * tab 作用域只存内存、导航后重应用；origin 作用域写入 config.contentStyles，跨标签/跨重启。
 */
export function createCssInjector(deps: InjectorDeps) {
  const applied = new Map<string, AppliedStyle[]>()

  function tabEntries(tabId: string): AppliedStyle[] {
    let entries = applied.get(tabId)
    if (!entries) {
      entries = []
      applied.set(tabId, entries)
    }
    return entries
  }

  function originOfTab(tabId: string): string {
    try {
      return new URL(deps.getTabUrl(tabId)).origin
    } catch {
      return ''
    }
  }

  async function insert(tabId: string, entry: Omit<AppliedStyle, 'key'>): Promise<AppliedStyle> {
    const wc = deps.getWebContents(tabId)
    if (!wc || wc.isDestroyed()) return { ...entry, key: null }
    try {
      const key = await wc.insertCSS(entry.css, { cssOrigin: 'user' })
      return { ...entry, key }
    } catch {
      return { ...entry, key: null }
    }
  }

  function removeKey(tabId: string, key: string | null): void {
    if (!key) return
    const wc = deps.getWebContents(tabId)
    if (!wc || wc.isDestroyed()) return
    void wc.removeInsertedCSS(key).catch(() => undefined)
  }

  function clearApplied(tabId: string): AppliedStyle[] {
    const entries = applied.get(tabId) ?? []
    for (const entry of entries) removeKey(tabId, entry.key)
    applied.delete(tabId)
    return entries
  }

  async function apply(input: CssApplyInput): Promise<CssResult> {
    // 默认仍然只服务 Agent 标签：目标若是用户标签，必须由服务层拿到审批后显式放行。
    if (!deps.isAgentTab(input.tabId) && input.allowUserTab !== true) {
      throw new InjectError('ACTION_FAILED', 'Styles can only be injected into Agent tabs without the user approving this tab.')
    }
    if (!input.css || Buffer.byteLength(input.css, 'utf8') > MAX_CONTENT_STYLE_BYTES) {
      throw new InjectError('STYLE_TOO_LARGE', `A style is limited to ${MAX_CONTENT_STYLE_BYTES} bytes.`)
    }
    const origin = input.scope === 'origin' ? normalizeContentStyleOrigin(originOfTab(input.tabId)) : null
    if (input.scope === 'origin' && !origin) throw new InjectError('STYLE_LIMIT_REACHED', 'Origin-scoped styles need an http(s) page.')

    const styleId = newContentStyleId()
    if (input.scope === 'origin' && origin) {
      const styles = deps.getContentStyles()
      try {
        assertStyleBudget(styles, origin, input.css)
      } catch (error) {
        if (error instanceof StyleStoreError) throw new InjectError(error.code, error.message)
        throw error
      }
      const next: BrowserContentStyle[] = [...styles, { id: styleId, origin, css: input.css, ...(input.description ? { description: input.description } : {}), createdAt: Date.now() }]
      await deps.updateContentStyles(next)
    }
    const entry = await insert(input.tabId, { styleId, scope: input.scope, origin: origin ?? '', css: input.css })
    tabEntries(input.tabId).push(entry)
    return { styleId, scope: input.scope, ...(origin ? { origin } : {}), applied: entry.key !== null }
  }

  async function remove(input: CssRemoveInput): Promise<CssResult> {
    // 撤销不卡所有权：用户标签上已注入的样式也必须能随时移除。
    const entries = applied.get(input.tabId) ?? []
    if (input.styleId) {
      const index = entries.findIndex((entry) => entry.styleId === input.styleId)
      const configured = deps.getContentStyles().find((style) => style.id === input.styleId)
      if (index < 0 && !configured) throw new InjectError('STYLE_NOT_FOUND', `Style ${input.styleId} was not found.`)
      if (index >= 0) {
        removeKey(input.tabId, entries[index].key)
        entries.splice(index, 1)
      }
      if (configured) {
        await deps.updateContentStyles(deps.getContentStyles().filter((style) => style.id !== input.styleId))
        // 其他标签上的同一 origin 样式同步移除。
        for (const [tabId, list] of applied) {
          const entryIndex = list.findIndex((entry) => entry.styleId === input.styleId)
          if (entryIndex < 0) continue
          removeKey(tabId, list[entryIndex].key)
          list.splice(entryIndex, 1)
        }
      }
      return { styleId: input.styleId, scope: configured ? 'origin' : 'tab', applied: false, removed: 1 }
    }
    const scope = input.scope ?? 'tab'
    if (scope === 'tab') {
      const kept = entries.filter((entry) => entry.scope !== 'tab')
      const removedEntries = entries.filter((entry) => entry.scope === 'tab')
      for (const entry of removedEntries) removeKey(input.tabId, entry.key)
      applied.set(input.tabId, kept)
      return { styleId: '', scope: 'tab', applied: false, removed: removedEntries.length }
    }
    const origin = originOfTab(input.tabId)
    const styles = deps.getContentStyles()
    const removedStyles = styles.filter((style) => style.origin === origin)
    if (removedStyles.length > 0) await deps.updateContentStyles(styles.filter((style) => style.origin !== origin))
    let removed = 0
    for (const [tabId, list] of applied) {
      for (let index = list.length - 1; index >= 0; index -= 1) {
        if (list[index].scope !== 'origin' || list[index].origin !== origin) continue
        removeKey(tabId, list[index].key)
        list.splice(index, 1)
        if (tabId === input.tabId) removed += 1
      }
    }
    return { styleId: '', scope: 'origin', ...(origin ? { origin } : {}), applied: false, removed: Math.max(removed, removedStyles.length) }
  }

  /** 导航/刷新后重插：清掉旧 key，按「tab 内存样式 + 当前 origin 持久样式」恢复。
   * 用户标签只重插已经对该标签批准过的 tab 作用域样式，不把 origin 持久样式带过去。 */
  async function reapply(tabId: string): Promise<void> {
    const agentTab = deps.isAgentTab(tabId)
    if (!agentTab && (applied.get(tabId) ?? []).length === 0) return
    const previous = applied.get(tabId) ?? []
    for (const entry of previous) removeKey(tabId, entry.key)
    const tabScope = previous.filter((entry) => entry.scope === 'tab')
    const origin = originOfTab(tabId)
    const originStyles = agentTab && origin ? deps.getContentStyles().filter((style) => style.origin === origin) : []
    const next: AppliedStyle[] = []
    for (const entry of tabScope) next.push(await insert(tabId, { styleId: entry.styleId, scope: 'tab', origin: entry.origin, css: entry.css }))
    for (const style of originStyles) {
      if (next.some((entry) => entry.styleId === style.id)) continue
      next.push(await insert(tabId, { styleId: style.id, scope: 'origin', origin: style.origin, css: style.css }))
    }
    applied.set(tabId, next)
  }

  function disposeTab(tabId: string): void {
    clearApplied(tabId)
  }

  function disposeAll(): void {
    for (const tabId of [...applied.keys()]) clearApplied(tabId)
  }

  return { apply, remove, reapply, disposeTab, disposeAll }
}

export type CssInjector = ReturnType<typeof createCssInjector>
