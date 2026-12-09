import { Copy, Fingerprint, KeyRound, MonitorSmartphone, Play, QrCode, RefreshCw, ShieldAlert, Smartphone, Square, Trash2, Wifi } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import QRCode from 'react-qr-code'
import type { RemoteGatewayInterfaceKind, RemoteScope, RemoteTrustedDevice } from '../../../shared/remoteGateway/types'
import { ModalShell } from '../../components/ModalShell'
import { Button } from '../../components/ui/button'
import { Checkbox } from '../../components/ui/checkbox'
import { Input } from '../../components/ui/input'
import { Select } from '../../components/ui/select'
import { useNowTicker } from '../../hooks/useNowTicker'
import { useI18n } from '../../i18n'
import { useRemoteGatewaySettingsDraft } from './remoteGateway/useRemoteGatewaySettingsDraft'

const ALL_SCOPES: RemoteScope[] = ['system:read', 'project:read', 'project:files:read', 'agent:read', 'transcript:read', 'agent:send', 'agent:cancel', 'approval:read', 'approval:respond']

const DEFAULT_READ_SCOPES: RemoteScope[] = ['system:read', 'project:read', 'agent:read', 'transcript:read', 'approval:read']

const SCOPE_LABEL_KEYS: Record<RemoteScope, string> = {
  'system:read': 'remoteAccess.scope.systemRead',
  'project:read': 'remoteAccess.scope.projectRead',
  'project:files:read': 'remoteAccess.scope.projectFilesRead',
  'agent:read': 'remoteAccess.scope.agentRead',
  'transcript:read': 'remoteAccess.scope.transcriptRead',
  'agent:send': 'remoteAccess.scope.agentSend',
  'agent:cancel': 'remoteAccess.scope.agentCancel',
  'approval:read': 'remoteAccess.scope.approvalRead',
  'approval:respond': 'remoteAccess.scope.approvalRespond',
}

const KIND_LABEL_KEYS: Record<RemoteGatewayInterfaceKind, string> = {
  wifi: 'remoteAccess.kind.wifi',
  ethernet: 'remoteAccess.kind.ethernet',
  vpn: 'remoteAccess.kind.vpn',
  virtual: 'remoteAccess.kind.virtual',
  other: 'remoteAccess.kind.other',
}

function formatTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return new Intl.DateTimeFormat(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

function shortFingerprint(value: string | undefined): string {
  if (!value) return '—'
  return `${value.slice(0, 12)}…${value.slice(-6)}`
}

function describeError(error: string, t: (key: string) => string): string {
  if (error === 'load-failed') return t('remoteAccess.errors.load')
  if (error === 'save-failed') return t('remoteAccess.errors.save')
  if (error === 'no-interface') return t('remoteAccess.noInterfaces')
  if (error === 'approve-failed') return t('remoteAccess.errors.approve')
  if (error === 'revoke-failed') return t('remoteAccess.errors.revoke')
  if (error === 'rotate-failed') return t('remoteAccess.errors.rotate')
  if (error === 'stop-failed' || error === 'start-failed') return t('remoteAccess.errors.start')
  return error
}

export function SettingsLanRemotePanel() {
  const { t } = useI18n()
  const draft = useRemoteGatewaySettingsDraft()
  const { config, status, devices, logs, pairing, loading, saving, error, savedHint } = draft
  const running = status?.running ?? false
  const identity = status?.identity
  const pending = status?.pendingPairing ?? null
  const [pendingScopes, setPendingScopes] = useState<RemoteScope[]>(DEFAULT_READ_SCOPES)
  const [revokeTarget, setRevokeTarget] = useState<RemoteTrustedDevice | null>(null)
  const [compromisedOpen, setCompromisedOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedRule, setCopiedRule] = useState(false)
  const [showVirtual, setShowVirtual] = useState(false)
  // 倒计时只走本地时钟：仅在有配对码时订阅共享走表，不产生任何网络轮询。
  const now = useNowTicker(Boolean(pairing))

  useEffect(() => {
    setPendingScopes(DEFAULT_READ_SCOPES)
  }, [pending?.requestId])

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copied])

  useEffect(() => {
    if (!copiedRule) return
    const timer = window.setTimeout(() => setCopiedRule(false), 1600)
    return () => window.clearTimeout(timer)
  }, [copiedRule])

  const interfaces = status?.interfaces ?? []
  const virtualCount = interfaces.filter((item) => item.kind === 'virtual').length
  // 虚拟网卡（WSL/Hyper-V/Docker 常见 172.x）默认折叠；已选中的那张始终可见，避免选中项凭空消失。
  const visibleInterfaces = interfaces.filter((item) => item.kind !== 'virtual' || showVirtual || item.address === draft.bindDraft || item.address === status?.bindAddress)
  const boundGone = running && Boolean(status?.bindAddress) && !interfaces.some((item) => item.address === status?.bindAddress)
  const switchTarget = running && draft.bindDraft && draft.bindDraft !== status?.bindAddress ? draft.bindDraft : ''
  // 按端口放行而不是按 exe：开发态每次重装依赖/升 Electron，程序路径都会变，旧规则就不再匹配。
  const firewallPort = status?.port || 43128
  const firewallCommand = `netsh advfirewall firewall add rule name="Workbench LAN ${firewallPort}" dir=in action=allow protocol=TCP localport=${firewallPort} profile=any`

  const statusCards = useMemo(
    () => [
      {
        label: t('remoteAccess.status.label'),
        value: running ? t('remoteAccess.status.running') : t('remoteAccess.status.stopped'),
      },
      {
        label: t('remoteAccess.address'),
        value: status?.bindAddress ? `${status.bindAddress}:${status.port}` : t('remoteAccess.notAvailable'),
      },
      {
        label: t('remoteAccess.fingerprint'),
        value: shortFingerprint(identity?.spkiFingerprint),
      },
      {
        label: t('remoteAccess.sessions'),
        value: `${status?.activeSessions ?? 0} / ${status?.deviceCount ?? 0}`,
      },
    ],
    [identity?.spkiFingerprint, running, status?.activeSessions, status?.bindAddress, status?.deviceCount, status?.port, t],
  )

  const toggleScope = (scope: RemoteScope, checked: boolean) => {
    setPendingScopes((current) => (checked ? [...new Set([...current, scope])] : current.filter((item) => item !== scope)))
  }

  const copyPairing = async () => {
    if (!pairing) return
    try {
      await navigator.clipboard.writeText(pairing.payload)
      setCopied(true)
    } catch {
      // 剪贴板不可用时不打断操作。
    }
  }

  const copyFirewallCommand = async () => {
    try {
      await navigator.clipboard.writeText(firewallCommand)
      setCopiedRule(true)
    } catch {
      // 剪贴板不可用时不打断操作。
    }
  }

  const remainingSeconds = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0

  return (
    <div className="space-y-8">
      <div className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="section-label mb-3">{t('remoteAccess.kicker')}</p>
            <h2 className="text-[28px] font-semibold tracking-[-0.04em] text-[color:var(--color-foreground)]">{t('remoteAccess.title')}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.description')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => void draft.reload()} loading={loading} disabled={saving}>
              <RefreshCw className="h-4 w-4" />
              {t('remoteAccess.refresh')}
            </Button>
            <Button onClick={() => void (running ? draft.stop() : draft.start())} disabled={saving || loading}>
              {running ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {running ? t('remoteAccess.stop') : t('remoteAccess.start')}
            </Button>
          </div>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {statusCards.map((card) => (
            <div key={card.label} className="rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-3">
              <div className="text-xs text-[color:var(--color-muted-foreground)]">{card.label}</div>
              <div className="mt-1 truncate text-sm font-medium text-[color:var(--color-foreground)]">{card.value}</div>
            </div>
          ))}
        </div>

        {status?.error && (
          <p className="mt-4 text-xs text-[color:var(--color-destructive)]">
            {t('remoteAccess.errors.start')} · {status.error}
          </p>
        )}
        {error && <p className="mt-2 text-xs text-[color:var(--color-destructive)]">{describeError(error, t)}</p>}
        {savedHint === 'rotation-announced' && <p className="mt-2 text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.plannedAnnounced')}</p>}
        {savedHint === 'rotation-done' && <p className="mt-2 text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.rotateDone')}</p>}
        {identity?.mode === 'ephemeral' && <p className="mt-2 text-xs leading-5 text-[color:var(--color-warning)]">{t('remoteAccess.insecureStorage')}</p>}
      </div>

      <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex items-center gap-2">
          <Wifi className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.setupTitle')}</h3>
        </div>
        <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.setupHint')}</p>
        <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.addressHint')}</p>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {visibleInterfaces.map((item) => {
            const selected = draft.bindDraft === item.address
            const listening = running && status?.bindAddress === item.address
            return (
              <button
                key={item.address}
                type="button"
                onClick={() => draft.setBindDraft(item.address)}
                className={`flex items-center justify-between gap-3 rounded-[16px] border px-4 py-3 text-left text-sm transition-colors ${
                  selected ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/8 text-[color:var(--color-foreground)]' : 'border-[color:var(--color-border)] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/50'
                }`}
              >
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-medium">{item.name}</span>
                    <span className="shrink-0 rounded-full bg-[color:var(--color-background-sunken)] px-1.5 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">{t(KIND_LABEL_KEYS[item.kind])}</span>
                  </span>
                  <span className="mt-0.5 block font-mono text-xs">{item.address}</span>
                </span>
                {listening ? <span className="shrink-0 text-[10px] font-medium text-[color:var(--color-primary)]">{t('remoteAccess.listeningBadge')}</span> : selected ? <span className="h-2 w-2 shrink-0 rounded-full bg-[color:var(--color-primary)]" /> : null}
              </button>
            )
          })}
        </div>
        {interfaces.length === 0 && <p className="mt-3 text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.noInterfaces')}</p>}
        {virtualCount > 0 && (
          <Button variant="ghost" size="sm" className="mt-2 -ml-2" onClick={() => setShowVirtual((current) => !current)}>
            {showVirtual ? t('remoteAccess.hideVirtual') : t('remoteAccess.showVirtual', { count: String(virtualCount) })}
          </Button>
        )}
        {boundGone && <p className="mt-3 text-xs leading-5 text-[color:var(--color-warning)]">{t('remoteAccess.interfaceGone')}</p>}
        <div className="mt-4 flex flex-wrap items-end gap-4">
          {!running && (
            <label className="block w-40 text-xs text-[color:var(--color-muted-foreground)]">
              <span className="mb-1.5 block font-medium text-[color:var(--color-foreground)]">{t('remoteAccess.portLabel')}</span>
              <Input value={draft.portDraft} inputMode="numeric" onChange={(event) => draft.setPortDraft(event.target.value)} />
            </label>
          )}
          {running ? (
            <Button onClick={() => void draft.applyInterface(draft.bindDraft)} loading={saving} disabled={!switchTarget}>
              <RefreshCw className="h-4 w-4" />
              {t('remoteAccess.switchInterface')}
            </Button>
          ) : (
            <Button onClick={() => void draft.start()} loading={saving} disabled={!draft.bindDraft}>
              <Play className="h-4 w-4" />
              {t('remoteAccess.start')}
            </Button>
          )}
        </div>
        <p className="mt-3 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{running ? (switchTarget ? t('remoteAccess.switchHint') : t('remoteAccess.onSelected')) : t('remoteAccess.startHint')}</p>
        {!running && <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.portHint')}</p>}
      </div>

      {running && (
        <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
            <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.troubleshootTitle')}</h3>
          </div>
          <ul className="mt-3 space-y-1.5 text-xs leading-5 text-[color:var(--color-muted-foreground)]">
            <li>· {t('remoteAccess.troubleshootFirewall')}</li>
            <li>· {t('remoteAccess.troubleshootProfile')}</li>
            <li>· {t('remoteAccess.troubleshootInterface')}</li>
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void copyFirewallCommand()}>
              <Copy className="h-3.5 w-3.5" />
              {copiedRule ? t('remoteAccess.copied') : t('remoteAccess.troubleshootCopy')}
            </Button>
            <span className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.troubleshootCopyHint')}</span>
          </div>
          <code className="mt-2 block overflow-x-auto rounded-[12px] bg-[color:var(--color-background-sunken)]/60 px-3 py-2 font-mono text-[11px] text-[color:var(--color-muted-foreground)]">{firewallCommand}</code>
        </div>
      )}

      {running && pairing && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
          <div className="rounded-[24px] border px-6 py-6 surface-card" style={{ borderColor: 'var(--color-border)' }}>
            <div className="flex items-center gap-2">
              <QrCode className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
              <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.qrTitle')}</h3>
            </div>
            <div className="mt-4 flex justify-center rounded-[18px] bg-white p-4">
              <QRCode value={pairing.payload} size={196} bgColor="#ffffff" fgColor="#111111" />
            </div>
            <p className="mt-3 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.qrHint')}</p>
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[color:var(--color-warning)]">{t('remoteAccess.qrExpires', { seconds: String(remainingSeconds) })}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => void draft.refreshPairing()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('remoteAccess.qrRefresh')}
                </Button>
                <Button variant="outline" size="sm" onClick={() => void copyPairing()}>
                  <Copy className="h-3.5 w-3.5" />
                  {copied ? t('remoteAccess.copied') : t('remoteAccess.copyPayload')}
                </Button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {pairing.addresses.map((item) => (
                <span key={`${item.ip}:${item.port}`} className="rounded-full bg-[color:var(--color-background-sunken)] px-2.5 py-1 font-mono text-[11px] text-[color:var(--color-muted-foreground)]">
                  {item.ip}:{item.port}
                </span>
              ))}
            </div>
          </div>

          <div className="space-y-6">
            {pending && (
              <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-warning)', boxShadow: 'inset 3px 0 0 var(--color-warning)' }}>
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-[color:var(--color-warning)]" />
                  <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.pendingTitle')}</h3>
                </div>
                <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.pendingHint')}</p>
                <div className="mt-4 flex flex-wrap items-center gap-4">
                  <div>
                    <div className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.verificationCode')}</div>
                    <div className="mt-1 font-mono text-2xl font-semibold tracking-[0.24em] text-[color:var(--color-foreground)]">
                      {pending.verificationCode.slice(0, 2)} {pending.verificationCode.slice(2, 4)} {pending.verificationCode.slice(4, 6)}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-[color:var(--color-foreground)]">{pending.deviceName}</div>
                    <div className="mt-0.5 text-xs text-[color:var(--color-muted-foreground)]">
                      {pending.platform} · {pending.hardwareBacked ? t('remoteAccess.hardwareBacked') : t('remoteAccess.noHardwareKey')}
                    </div>
                  </div>
                </div>
                <div className="mt-4">
                  <div className="text-xs font-medium text-[color:var(--color-foreground)]">{t('remoteAccess.scopesLabel')}</div>
                  <p className="mt-1 text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.scopesHint')}</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {ALL_SCOPES.map((scope) => (
                      <label key={scope} className="flex items-center gap-2 text-xs text-[color:var(--color-foreground)]">
                        <Checkbox className="h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={pendingScopes.includes(scope)} onChange={(event) => toggleScope(scope, event.target.checked)} />
                        {t(SCOPE_LABEL_KEYS[scope])}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="mt-4 flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => void draft.rejectPairing(pending.requestId)}>
                    {t('remoteAccess.reject')}
                  </Button>
                  <Button onClick={() => void draft.approvePairing(pendingScopes)}>{t('remoteAccess.approve')}</Button>
                </div>
              </div>
            )}

            <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
              <div className="flex items-center gap-2">
                <MonitorSmartphone className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
                <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.devicesTitle')}</h3>
              </div>
              <div className="mt-3 space-y-2">
                {devices.filter((device) => !device.revokedAt).length === 0 && <p className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.devicesEmpty')}</p>}
                {devices
                  .filter((device) => !device.revokedAt)
                  .map((device) => (
                    <div key={device.deviceId} className="flex flex-wrap items-center gap-3 rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-[color:var(--color-foreground)]">{device.name}</div>
                        <div className="mt-0.5 text-xs text-[color:var(--color-muted-foreground)]">
                          {device.platform} · {t('remoteAccess.deviceScopes', { count: String(device.scopes.length) })} · {t('remoteAccess.lastSeen', { time: formatTime(device.lastSeenAt) })}
                        </div>
                      </div>
                      <Button variant="ghost" size="sm" onClick={() => setRevokeTarget(device)}>
                        <Trash2 className="h-3.5 w-3.5" />
                        {t('remoteAccess.revoke')}
                      </Button>
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {identity && (
        <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
            <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.securityTitle')}</h3>
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-3">
              <div className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.hostId')}</div>
              <div className="mt-1 truncate font-mono text-xs text-[color:var(--color-foreground)]">{identity.hostId}</div>
            </div>
            <div className="rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-3">
              <div className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.fingerprint')}</div>
              <div className="mt-1 flex items-center gap-1.5 truncate font-mono text-xs text-[color:var(--color-foreground)]">
                <Fingerprint className="h-3.5 w-3.5 shrink-0" />
                {identity.spkiFingerprint}
              </div>
            </div>
            <div className="rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-3">
              <div className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.certExpiry')}</div>
              <div className="mt-1 text-sm font-medium text-[color:var(--color-foreground)]">{formatTime(identity.certExpiresAt)}</div>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void draft.rotateHostKey('planned')} disabled={!running}>
              {t('remoteAccess.rotatePlanned')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setCompromisedOpen(true)}>
              <ShieldAlert className="h-3.5 w-3.5 text-[color:var(--color-destructive)]" />
              {t('remoteAccess.rotateCompromised')}
            </Button>
          </div>
          <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">
            {t('remoteAccess.rotatePlannedHint')} {t('remoteAccess.rotateCompromisedHint')}
          </p>
        </div>
      )}

      <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.filesPushTitle')}</h3>
          <Select
            ariaLabel={t('remoteAccess.filesPushTitle')}
            value={config?.filesPush ?? 'auto'}
            disabled={saving || !config}
            options={[
              { value: 'auto', label: t('remoteAccess.filesPushAuto') },
              { value: 'on', label: t('remoteAccess.filesPushOn') },
              { value: 'off', label: t('remoteAccess.filesPushOff') },
            ]}
            onChange={(value) => void draft.setFilesPush(value === 'on' || value === 'off' ? value : 'auto')}
          />
        </div>
        <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.filesPushHint')}</p>
      </div>

      <div className="rounded-[24px] border px-6 py-5 surface-card" style={{ borderColor: 'var(--color-border)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.logsTitle')}</h3>
          <label className="flex items-center gap-2 text-xs text-[color:var(--color-muted-foreground)]">
            <Checkbox className="h-3.5 w-3.5 accent-[color:var(--color-primary)]" checked={config?.auditLog !== false} disabled={saving || !config} onChange={(event) => void draft.setAuditLog(event.target.checked)} />
            {t('remoteAccess.logsToggle')}
          </label>
        </div>
        <p className="mt-2 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.logsToggleHint')}</p>
        <div className="mt-3 space-y-1.5">
          {logs.length === 0 && <p className="text-xs text-[color:var(--color-muted-foreground)]">{t('remoteAccess.logsEmpty')}</p>}
          {logs
            .slice(-10)
            .reverse()
            .map((entry, index) => (
              <div key={`${entry.at}-${index}`} className="flex items-baseline gap-3 text-xs">
                <span className="w-24 shrink-0 font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{formatTime(entry.at)}</span>
                <span className={`min-w-0 flex-1 truncate ${entry.level === 'error' ? 'text-[color:var(--color-destructive)]' : entry.level === 'warn' ? 'text-[color:var(--color-warning)]' : 'text-[color:var(--color-foreground)]'}`}>{entry.message}</span>
              </div>
            ))}
        </div>
      </div>

      <ModalShell open={Boolean(revokeTarget)} onClose={() => setRevokeTarget(null)} widthClassName="max-w-[460px]" ariaLabel={t('remoteAccess.revokeConfirmTitle')}>
        <div className="space-y-4 px-6 py-6">
          <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.revokeConfirmTitle')}</h3>
          <p className="text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.revokeConfirmBody')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setRevokeTarget(null)}>
              {t('remoteAccess.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (revokeTarget) void draft.revokeDevice(revokeTarget.deviceId)
                setRevokeTarget(null)
              }}
            >
              {t('remoteAccess.revoke')}
            </Button>
          </div>
        </div>
      </ModalShell>

      <ModalShell open={compromisedOpen} onClose={() => setCompromisedOpen(false)} widthClassName="max-w-[460px]" ariaLabel={t('remoteAccess.compromisedConfirmTitle')}>
        <div className="space-y-4 px-6 py-6">
          <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('remoteAccess.compromisedConfirmTitle')}</h3>
          <p className="text-sm leading-6 text-[color:var(--color-muted-foreground)]">{t('remoteAccess.compromisedConfirmBody')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCompromisedOpen(false)}>
              {t('remoteAccess.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                void draft.rotateHostKey('compromised')
                setCompromisedOpen(false)
              }}
            >
              {t('remoteAccess.rotateCompromised')}
            </Button>
          </div>
        </div>
      </ModalShell>
    </div>
  )
}
