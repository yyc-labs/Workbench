import { ShieldCheck, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LocalAgentBrowserConfig, LocalAgentBrowserStatus } from '../../../shared/browserAgent/types'
import { MAX_BROWSER_IDLE_CLOSE_MINUTES, MAX_BROWSER_RUNTIME_VIEWPORT_HEIGHT, MAX_BROWSER_RUNTIME_VIEWPORT_WIDTH, MAX_BROWSER_SCREENSHOT_QUALITY, MAX_BROWSER_TABS_PER_THREAD, MIN_BROWSER_RUNTIME_VIEWPORT_HEIGHT, MIN_BROWSER_RUNTIME_VIEWPORT_WIDTH } from '../../../shared/browserAgent/types'
import type { LocalAgentConfig } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import { useI18n } from '../../i18n'

type Props = {
  config: LocalAgentConfig
  onPersist: (next: LocalAgentConfig) => Promise<void>
}

/**
 * Agent 浏览器设置：Agent 与用户共用应用内嵌浏览器（同一 session），
 * 这里只保留来源策略、标签上限、空闲回收、截图质量、受信模式与「记住站点」清单。
 */
export function LocalAgentBrowserSettings({ config, onPersist }: Props) {
  const { t } = useI18n()
  const browser = config.browser
  const [status, setStatus] = useState<LocalAgentBrowserStatus | null>(null)
  const [trustOpen, setTrustOpen] = useState(false)
  const [trustedOpen, setTrustedOpen] = useState(false)
  const [allowedText, setAllowedText] = useState(browser.allowedOrigins.join('\n'))
  const [blockedText, setBlockedText] = useState(browser.blockedOrigins.join('\n'))
  const [idleDraft, setIdleDraft] = useState(String(browser.idleCloseMinutes))
  const [tabsDraft, setTabsDraft] = useState(String(browser.maxTabsPerThread))
  const [qualityDraft, setQualityDraft] = useState(String(browser.screenshotQuality))
  const [viewportWidthDraft, setViewportWidthDraft] = useState(String(browser.runtimeViewport.width))
  const [viewportHeightDraft, setViewportHeightDraft] = useState(String(browser.runtimeViewport.height))

  useEffect(() => {
    setAllowedText(browser.allowedOrigins.join('\n'))
  }, [browser.allowedOrigins])
  useEffect(() => {
    setBlockedText(browser.blockedOrigins.join('\n'))
  }, [browser.blockedOrigins])
  useEffect(() => {
    setIdleDraft(String(browser.idleCloseMinutes))
  }, [browser.idleCloseMinutes])
  useEffect(() => {
    setTabsDraft(String(browser.maxTabsPerThread))
  }, [browser.maxTabsPerThread])
  useEffect(() => {
    setQualityDraft(String(browser.screenshotQuality))
  }, [browser.screenshotQuality])
  useEffect(() => {
    setViewportWidthDraft(String(browser.runtimeViewport.width))
  }, [browser.runtimeViewport.width])
  useEffect(() => {
    setViewportHeightDraft(String(browser.runtimeViewport.height))
  }, [browser.runtimeViewport.height])

  useEffect(() => {
    let disposed = false
    void window.electronAPI
      .getBrowserAgentStatus()
      .then((snapshot) => {
        if (!disposed) setStatus(snapshot)
      })
      .catch(() => undefined)
    const dispose = window.electronAPI.onBrowserAgentStatus((snapshot) => {
      if (!disposed) setStatus(snapshot)
    })
    return () => {
      disposed = true
      dispose()
    }
  }, [])

  const update = (patch: Partial<LocalAgentBrowserConfig>) => onPersist({ ...config, browser: { ...browser, ...patch } })

  const splitRules = (value: string): string[] =>
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)

  return (
    <section className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
      <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('localAgent.settings.browserSectionTitle')}</h3>
      <p className="mt-2 text-xs leading-6 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserSectionNote')}</p>

      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
        <label className="inline-flex items-center gap-2 text-xs font-medium text-[color:var(--color-foreground)]">
          <Checkbox checked={browser.enabled} onChange={(event) => (event.target.checked ? setTrustOpen(true) : void update({ enabled: false }))} />
          {t('localAgent.settings.browserEnabled')}
        </label>
        <label className="inline-flex items-center gap-2 text-xs text-[color:var(--color-foreground)]">
          <Checkbox checked={browser.trustedMode} onChange={(event) => (event.target.checked ? setTrustedOpen(true) : void update({ trustedMode: false }))} />
          {t('localAgent.settings.browserTrustedMode')}
        </label>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">
          <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.8} />
          {status?.connected ? t('localAgent.settings.browserStatusConnected') : t('localAgent.settings.browserStatusIdle')}
          {' · '}
          {t('localAgent.settings.browserStatusTabs', { count: String(status?.tabs.length ?? 0) })}
        </span>
      </div>
      <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserTrustedModeHint')}</span>
      <label className="mt-2 inline-flex items-center gap-2 text-xs text-[color:var(--color-foreground)]">
        <Checkbox checked={browser.pageScript} onChange={(event) => void update({ pageScript: event.target.checked })} />
        {t('localAgent.settings.browserPageScript')}
      </label>
      <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserPageScriptHint')}</span>
      <label className="mt-2 inline-flex items-center gap-2 text-xs text-[color:var(--color-foreground)]">
        <Checkbox checked={browser.autoFocusPanel !== false} onChange={(event) => void update({ autoFocusPanel: event.target.checked })} />
        {t('localAgent.settings.browserAutoFocusPanel')}
      </label>
      <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserAutoFocusPanelHint')}</span>
      {browser.enabled && status && !status.connected ? <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-warning)]">{t('localAgent.settings.browserCdpRestartHint')}</span> : null}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserViewportWidth')}</span>
          <Input
            type="number"
            min={MIN_BROWSER_RUNTIME_VIEWPORT_WIDTH}
            max={MAX_BROWSER_RUNTIME_VIEWPORT_WIDTH}
            value={viewportWidthDraft}
            onChange={(event) => setViewportWidthDraft(event.target.value)}
            onBlur={() => {
              const next = Math.min(MAX_BROWSER_RUNTIME_VIEWPORT_WIDTH, Math.max(MIN_BROWSER_RUNTIME_VIEWPORT_WIDTH, Math.trunc(Number(viewportWidthDraft) || browser.runtimeViewport.width)))
              setViewportWidthDraft(String(next))
              if (next !== browser.runtimeViewport.width) void update({ runtimeViewport: { ...browser.runtimeViewport, width: next } })
            }}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserViewportHeight')}</span>
          <Input
            type="number"
            min={MIN_BROWSER_RUNTIME_VIEWPORT_HEIGHT}
            max={MAX_BROWSER_RUNTIME_VIEWPORT_HEIGHT}
            value={viewportHeightDraft}
            onChange={(event) => setViewportHeightDraft(event.target.value)}
            onBlur={() => {
              const next = Math.min(MAX_BROWSER_RUNTIME_VIEWPORT_HEIGHT, Math.max(MIN_BROWSER_RUNTIME_VIEWPORT_HEIGHT, Math.trunc(Number(viewportHeightDraft) || browser.runtimeViewport.height)))
              setViewportHeightDraft(String(next))
              if (next !== browser.runtimeViewport.height) void update({ runtimeViewport: { ...browser.runtimeViewport, height: next } })
            }}
          />
        </label>
      </div>
      <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserRuntimeViewportHint')}</span>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserAllowedOrigins')}</span>
          <textarea
            className="w-full min-h-[84px] resize-y rounded-[12px] border bg-[color:var(--color-card)]/60 px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
            style={{ borderColor: 'var(--color-border)' }}
            value={allowedText}
            placeholder="example.com&#10;*.example.com"
            onChange={(event) => setAllowedText(event.target.value)}
            onBlur={() => {
              const next = splitRules(allowedText)
              if (next.join('\n') !== browser.allowedOrigins.join('\n')) void update({ allowedOrigins: next })
            }}
          />
          <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserAllowedOriginsHint')}</span>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserBlockedOrigins')}</span>
          <textarea
            className="w-full min-h-[84px] resize-y rounded-[12px] border bg-[color:var(--color-card)]/60 px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] outline-none focus:border-[color:var(--color-primary)]"
            style={{ borderColor: 'var(--color-border)' }}
            value={blockedText}
            onChange={(event) => setBlockedText(event.target.value)}
            onBlur={() => {
              const next = splitRules(blockedText)
              if (next.join('\n') !== browser.blockedOrigins.join('\n')) void update({ blockedOrigins: next })
            }}
          />
          <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserBlockedOriginsHint')}</span>
        </label>
      </div>

      <div className="mt-4 rounded-[14px] border px-3.5 py-3" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserApprovedOrigins')}</span>
          {browser.approvedOrigins.length > 0 ? (
            <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[10px]" onClick={() => void update({ approvedOrigins: [] })}>
              <Trash2 className="h-3 w-3" strokeWidth={1.8} />
              {t('localAgent.settings.browserApprovedClear')}
            </button>
          ) : null}
        </div>
        {browser.approvedOrigins.length === 0 ? (
          <p className="mt-1.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserApprovedEmpty')}</p>
        ) : (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {browser.approvedOrigins.map((origin) => (
              <span key={origin} className="inline-flex items-center gap-1 rounded-full bg-[color:var(--color-accent)]/60 px-2 py-0.5 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">
                {origin}
                <button type="button" className="rounded-full p-0.5 hover:bg-[color:var(--color-accent)]" onClick={() => void update({ approvedOrigins: browser.approvedOrigins.filter((item) => item !== origin) })} aria-label={t('localAgent.settings.browserApprovedRemove')}>
                  <Trash2 className="h-2.5 w-2.5" strokeWidth={1.8} />
                </button>
              </span>
            ))}
          </div>
        )}
        <span className="mt-1.5 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserApprovedOriginsHint')}</span>
      </div>

      <div className="mt-4 rounded-[14px] border px-3.5 py-3" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserContentStyles')}</span>
          {browser.contentStyles.length > 0 ? (
            <button type="button" className="quiet-control inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[10px]" onClick={() => void update({ contentStyles: [] })}>
              <Trash2 className="h-3 w-3" strokeWidth={1.8} />
              {t('localAgent.settings.browserApprovedClear')}
            </button>
          ) : null}
        </div>
        {browser.contentStyles.length === 0 ? (
          <p className="mt-1.5 text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserContentStylesEmpty')}</p>
        ) : (
          <div className="mt-2 flex flex-col gap-1.5">
            {browser.contentStyles.map((style) => (
              <div key={style.id} className="flex items-center gap-2 rounded-[10px] bg-[color:var(--color-accent)]/40 px-2 py-1">
                <span className="min-w-0 shrink-0 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{style.origin}</span>
                <span className="min-w-0 flex-1 truncate text-[10px] text-[color:var(--color-foreground)]">{style.description || style.id}</span>
                <button
                  type="button"
                  className="rounded-full p-0.5 text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]"
                  onClick={() => void update({ contentStyles: browser.contentStyles.filter((item) => item.id !== style.id) })}
                  aria-label={t('localAgent.settings.browserContentStylesRemove')}
                >
                  <Trash2 className="h-2.5 w-2.5" strokeWidth={1.8} />
                </button>
              </div>
            ))}
          </div>
        )}
        <span className="mt-1.5 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserContentStylesHint')}</span>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserIdleClose')}</span>
          <Input
            type="number"
            min={0}
            max={MAX_BROWSER_IDLE_CLOSE_MINUTES}
            value={idleDraft}
            onChange={(event) => setIdleDraft(event.target.value)}
            onBlur={() => {
              const next = Math.min(MAX_BROWSER_IDLE_CLOSE_MINUTES, Math.max(0, Math.trunc(Number(idleDraft) || 0)))
              setIdleDraft(String(next))
              if (next !== browser.idleCloseMinutes) void update({ idleCloseMinutes: next })
            }}
          />
          <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserIdleCloseHint')}</span>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserMaxTabs')}</span>
          <Input
            type="number"
            min={1}
            max={MAX_BROWSER_TABS_PER_THREAD}
            value={tabsDraft}
            onChange={(event) => setTabsDraft(event.target.value)}
            onBlur={() => {
              const next = Math.min(MAX_BROWSER_TABS_PER_THREAD, Math.max(1, Math.trunc(Number(tabsDraft) || 1)))
              setTabsDraft(String(next))
              if (next !== browser.maxTabsPerThread) void update({ maxTabsPerThread: next })
            }}
          />
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserScreenshotQuality')}</span>
          <Input
            type="number"
            min={30}
            max={MAX_BROWSER_SCREENSHOT_QUALITY}
            value={qualityDraft}
            onChange={(event) => setQualityDraft(event.target.value)}
            onBlur={() => {
              const next = Math.min(MAX_BROWSER_SCREENSHOT_QUALITY, Math.max(30, Math.trunc(Number(qualityDraft) || 70)))
              setQualityDraft(String(next))
              if (next !== browser.screenshotQuality) void update({ screenshotQuality: next })
            }}
          />
        </label>
      </div>

      <ConfirmDialog
        open={trustOpen}
        onClose={() => setTrustOpen(false)}
        onConfirm={() => {
          setTrustOpen(false)
          void update({ enabled: true })
        }}
        ariaLabel={t('localAgent.settings.browserTrustTitle')}
        title={t('localAgent.settings.browserTrustTitle')}
        description={t('localAgent.settings.browserTrustNote')}
        confirmLabel={t('localAgent.settings.browserConfirm')}
      />
      <ConfirmDialog
        open={trustedOpen}
        onClose={() => setTrustedOpen(false)}
        onConfirm={() => {
          setTrustedOpen(false)
          void update({ trustedMode: true })
        }}
        ariaLabel={t('localAgent.settings.browserTrustedConfirmTitle')}
        title={t('localAgent.settings.browserTrustedConfirmTitle')}
        description={t('localAgent.settings.browserTrustedConfirmNote')}
        confirmLabel={t('localAgent.settings.browserConfirm')}
      />
    </section>
  )
}
