import { ExternalLink, Monitor, PlugZap, RotateCcw, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LocalAgentBrowserConfig, LocalAgentBrowserRestorePolicy, LocalAgentBrowserStatus } from '../../../shared/browserAgent/types'
import { MAX_BROWSER_IDLE_CLOSE_MINUTES, MAX_BROWSER_SCREENSHOT_QUALITY, MAX_BROWSER_TABS_PER_THREAD } from '../../../shared/browserAgent/types'
import type { LocalAgentConfig } from '../../../shared/localAgent/types'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import { useI18n } from '../../i18n'

type Props = {
  config: LocalAgentConfig
  onPersist: (next: LocalAgentConfig) => Promise<void>
}

function RestorePolicyBadge({ policy }: { policy: LocalAgentBrowserRestorePolicy | null }) {
  const { t } = useI18n()
  if (!policy) return null
  const native = policy === 'native'
  return (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[10px] text-[color:var(--color-muted-foreground)]" style={{ borderColor: 'var(--color-border)' }} title={t(native ? 'localAgent.settings.browserRestoreNativeHint' : 'localAgent.settings.browserRestoreSnapshotHint')}>
      <RotateCcw className="h-3 w-3 shrink-0" strokeWidth={1.8} />
      {t('localAgent.settings.browserRestorePolicy')}: {t(native ? 'localAgent.settings.browserRestoreNative' : 'localAgent.settings.browserRestoreSnapshot')}
    </span>
  )
}

export function LocalAgentBrowserSettings({ config, onPersist }: Props) {
  const { t } = useI18n()
  const browser = config.browser
  const [status, setStatus] = useState<LocalAgentBrowserStatus | null>(null)
  const [restorePolicy, setRestorePolicy] = useState<LocalAgentBrowserRestorePolicy | null>(null)
  const [trustOpen, setTrustOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [executableDraft, setExecutableDraft] = useState(browser.executablePath ?? '')
  const [allowedText, setAllowedText] = useState(browser.allowedOrigins.join('\n'))
  const [blockedText, setBlockedText] = useState(browser.blockedOrigins.join('\n'))
  const [idleDraft, setIdleDraft] = useState(String(browser.idleCloseMinutes))
  const [tabsDraft, setTabsDraft] = useState(String(browser.maxTabsPerThread))
  const [qualityDraft, setQualityDraft] = useState(String(browser.screenshotQuality))

  useEffect(() => {
    setExecutableDraft(browser.executablePath ?? '')
  }, [browser.executablePath])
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

  /** 恢复策略由浏览器 profile 的偏好决定；回到窗口时刷新，用户在外面改了也能看到。 */
  const refreshRestorePolicy = () => {
    void window.electronAPI
      .getBrowserAgentRestorePolicy()
      .then(setRestorePolicy)
      .catch(() => undefined)
  }

  useEffect(() => {
    let disposed = false
    const load = () => {
      void window.electronAPI
        .getBrowserAgentRestorePolicy()
        .then((policy) => {
          if (!disposed) setRestorePolicy(policy)
        })
        .catch(() => undefined)
    }
    load()
    const onFocus = () => load()
    window.addEventListener('focus', onFocus)
    return () => {
      disposed = true
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  const update = (patch: Partial<LocalAgentBrowserConfig>) => onPersist({ ...config, browser: { ...browser, ...patch } })

  const errorText = (code: string | undefined, fallback: string | undefined): string => {
    switch (code) {
      case 'BROWSER_NOT_INSTALLED':
        return t('localAgent.browser.errors.BROWSER_NOT_INSTALLED')
      case 'BROWSER_PROFILE_LOCKED':
        return t('localAgent.browser.errors.BROWSER_PROFILE_LOCKED')
      case 'BROWSER_STANDALONE_ACTIVE':
        return t('localAgent.browser.errors.BROWSER_STANDALONE_ACTIVE')
      case 'BROWSER_START_FAILED':
        return t('localAgent.browser.errors.BROWSER_START_FAILED')
      case 'BROWSER_DISABLED':
        return t('localAgent.browser.errors.BROWSER_DISABLED')
      case 'BROWSER_IN_USE':
        return t('localAgent.browser.errors.BROWSER_IN_USE')
      default:
        return fallback ?? code ?? ''
    }
  }

  const splitRules = (value: string): string[] =>
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)

  const runTest = async () => {
    if (testing) return
    setTesting(true)
    setNotice(null)
    try {
      const result = await window.electronAPI.testBrowserAgentConnection()
      setNotice(result.ok ? t('localAgent.settings.browserTestOk', { path: result.executablePath ?? '' }) : errorText(result.errorCode, result.message))
      if (result.ok && result.executablePath) setExecutableDraft(result.executablePath)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setTesting(false)
    }
  }

  const detect = async () => {
    if (testing) return
    setTesting(true)
    setNotice(null)
    try {
      const result = await window.electronAPI.testBrowserAgentConnection()
      if (result.ok && result.executablePath) {
        setExecutableDraft(result.executablePath)
        await update({ executablePath: result.executablePath })
        setNotice(t('localAgent.settings.browserTestOk', { path: result.executablePath }))
      } else {
        setNotice(errorText(result.errorCode, result.message))
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setTesting(false)
    }
  }

  const openStandaloneNow = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const result = await window.electronAPI.openBrowserAgentStandalone()
      if (!result.ok) setNotice(errorText(result.errorCode, result.message))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
      refreshRestorePolicy()
    }
  }

  const closeStandaloneNow = async () => {
    setBusy(true)
    try {
      await window.electronAPI.closeBrowserAgentStandalone()
    } finally {
      setBusy(false)
      refreshRestorePolicy()
    }
  }

  const standaloneActive = status?.mode === 'user'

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
          <Checkbox checked={browser.headless} onChange={(event) => void update({ headless: event.target.checked })} />
          {t('localAgent.settings.browserHeadless')}
        </label>
        <button type="button" className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium" onClick={() => void runTest()} disabled={testing}>
          <PlugZap className="h-3.5 w-3.5" strokeWidth={1.8} />
          {testing ? t('localAgent.settings.browserTesting') : t('localAgent.settings.browserTest')}
        </button>
      </div>
      <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserHeadlessHint')}</span>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserExecutable')}</span>
          <div className="flex items-center gap-2">
            <Input
              value={executableDraft}
              placeholder="C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
              onChange={(event) => setExecutableDraft(event.target.value)}
              onBlur={() => {
                const next = executableDraft.trim() || undefined
                if (next !== browser.executablePath) void update({ executablePath: next })
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  const next = executableDraft.trim() || undefined
                  if (next !== browser.executablePath) void update({ executablePath: next })
                }
              }}
            />
            <button type="button" className="quiet-control inline-flex h-8 shrink-0 items-center rounded-full px-3 text-[11px] font-medium" onClick={() => void detect()} disabled={testing}>
              {t('localAgent.settings.browserDetect')}
            </button>
          </div>
          <span className="mt-1 block text-[10px] text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserExecutableHint')}</span>
        </label>
        <div>
          <span className="mb-1.5 block text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.settings.browserProfile')}</span>
          <p className="break-all rounded-[10px] bg-[color:var(--color-accent)]/50 px-2.5 py-2 font-mono text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{status?.profilePath ?? '—'}</p>
          {standaloneActive ? (
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-[color:var(--color-muted-foreground)]">
                <Monitor className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                {t('localAgent.settings.browserStandaloneActive')}
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <RestorePolicyBadge policy={restorePolicy} />
                <button type="button" className="quiet-control inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium" onClick={() => void closeStandaloneNow()} disabled={busy}>
                  <Square className="h-3 w-3" strokeWidth={1.8} />
                  {t('localAgent.settings.browserCloseStandalone')}
                </button>
              </span>
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" className="quiet-control inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium" onClick={() => void openStandaloneNow()} disabled={busy}>
                <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.8} />
                {t('localAgent.settings.browserStandalone')}
              </button>
              <RestorePolicyBadge policy={restorePolicy} />
            </div>
          )}
          <span className="mt-1 block text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.settings.browserStandaloneHint')}</span>
        </div>
      </div>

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

      {notice ? <p className="mt-3 text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{notice}</p> : null}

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
    </section>
  )
}
