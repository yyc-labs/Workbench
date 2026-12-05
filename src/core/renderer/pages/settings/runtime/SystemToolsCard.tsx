import { Check, CheckCircle2, CircleAlert, Copy, ExternalLink, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { SYSTEM_TOOL_TEST_TIMEOUT_MS, getSystemToolPlatform, systemToolInstallGuide, type SystemToolTestResult, type SystemToolDetection, type SystemToolId, type SystemToolsDetection } from '../../../../shared/systemTools'
import type { Capability } from '../../../../shared/types'
import { Button } from '../../../components/ui/button'
import { Input } from '../../../components/ui/input'
import { useI18n } from '../../../i18n'
import { useAppStore } from '../../../stores/appStore'
import { copyTextToClipboard } from '../../code/code.clipboard'

type SystemToolsCardProps = {
  capability: Capability | null
}

type Translate = (key: string, values?: Record<string, number | string>) => string

const TOOL_NAME_KEYS: Record<SystemToolId, string> = {
  pwsh: 'settingsRuntime.systemToolNames.pwsh',
  'windows-terminal': 'settingsRuntime.systemToolNames.windowsTerminal',
  git: 'settingsRuntime.systemToolNames.git',
  ripgrep: 'settingsRuntime.systemToolNames.ripgrep',
  libreoffice: 'settingsRuntime.systemToolNames.libreoffice',
  docker: 'settingsRuntime.systemToolNames.docker',
  'docker-desktop': 'settingsRuntime.systemToolNames.dockerDesktop',
}

/** 可点击填入的路径必须是绝对路径，裸命令名（交给 PATH）没有填充价值。 */
function isAbsoluteCommand(command: string, platform: string | undefined): boolean {
  if (!command) return false
  if (!platform || platform === 'win32') return /^[a-zA-Z]:[\\/]/.test(command) || command.startsWith('\\\\')
  return command.startsWith('/')
}

function sourceLabelKey(tool: SystemToolDetection): string {
  if (!tool.ok) return 'settingsRuntime.systemToolSourceFallback'
  if (tool.source === 'configured') return 'settingsRuntime.systemToolSourceConfigured'
  if (tool.source === 'candidate') return 'settingsRuntime.systemToolSourceCandidate'
  return 'settingsRuntime.systemToolSourcePath'
}

/** 把自检结果翻译成一句话：通过时给版本行，失败时给可行动的原因。 */
function describeTestResult(t: Translate, result: SystemToolTestResult): string {
  if (result.ok) {
    if (result.mode === 'existence') return t('settingsRuntime.systemToolTestOkExists')
    return result.version ? t('settingsRuntime.systemToolTestOkVersion', { version: result.version }) : t('settingsRuntime.systemToolTestOk')
  }
  switch (result.failure) {
    case 'timeout':
      return t('settingsRuntime.systemToolTestTimeout', { seconds: Math.round(SYSTEM_TOOL_TEST_TIMEOUT_MS / 1000) })
    case 'exit-code':
      return t('settingsRuntime.systemToolTestExitCode', { code: result.exitCode ?? '?' })
    case 'not-found':
      return t('settingsRuntime.systemToolTestNotFound')
    case 'unsupported':
      return t('settingsRuntime.systemToolTestUnsupported')
    default:
      return t('settingsRuntime.systemToolTestFailed', { message: result.message ?? '' })
  }
}

/** 系统工具路径：默认自动识别（PATH → 常见安装位置），也可以显式指定；支持一键自检。 */
function SystemToolsCard({ capability }: SystemToolsCardProps) {
  const { t } = useI18n()
  const configuredPaths = useAppStore((s) => s.config.systemToolPaths)
  const setSystemToolPath = useAppStore((s) => s.setSystemToolPath)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [detection, setDetection] = useState<SystemToolsDetection | null>(null)
  const [probing, setProbing] = useState(false)
  const [savingId, setSavingId] = useState<SystemToolId | null>(null)
  const [testingId, setTestingId] = useState<SystemToolId | null>(null)
  const [filledId, setFilledId] = useState<SystemToolId | null>(null)
  const [copiedId, setCopiedId] = useState<SystemToolId | null>(null)
  const [results, setResults] = useState<Partial<Record<SystemToolId, SystemToolTestResult>>>({})
  const [testErrors, setTestErrors] = useState<Partial<Record<SystemToolId, string>>>({})
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setDrafts(Object.fromEntries(Object.entries(configuredPaths ?? {}).map(([id, value]) => [id, value ?? ''])))
  }, [configuredPaths])

  const refresh = useCallback(async (force: boolean) => {
    setProbing(true)
    setError(null)
    try {
      setDetection(await window.electronAPI.detectSystemTools({ refresh: force }))
    } catch (detectError) {
      setError(detectError instanceof Error ? detectError.message : String(detectError))
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => {
    void refresh(false)
  }, [refresh])

  const tools = useMemo(() => detection?.tools ?? [], [detection])

  // 安装命令按宿主平台给；detection 未就绪时兜底 win32（那时也不渲染任何工具行）。
  const hostPlatform = detection ? getSystemToolPlatform(detection.platform) : 'win32'

  const save = async (id: SystemToolId, value?: string) => {
    setSavingId(id)
    setError(null)
    try {
      await setSystemToolPath(id, value)
      setFilledId((current) => (current === id ? null : current))
      setResults((current) => ({ ...current, [id]: undefined }))
      await refresh(true)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError))
    } finally {
      setSavingId(null)
    }
  }

  // 自检：真跑一次 `--version`（GUI 工具检查文件），结果只留在本卡片上，不写入配置。
  const runTest = async (id: SystemToolId) => {
    setTestingId(id)
    setTestErrors((current) => ({ ...current, [id]: undefined }))
    try {
      const result = await window.electronAPI.testSystemTool(id)
      setResults((current) => ({ ...current, [id]: result }))
    } catch (testError) {
      const message = testError instanceof Error ? testError.message : String(testError)
      setResults((current) => ({ ...current, [id]: undefined }))
      setTestErrors((current) => ({ ...current, [id]: message }))
    } finally {
      setTestingId(null)
    }
  }

  // 点击识别到的路径直接填进输入框，用户再点「保存」才落盘。
  const fillDraft = (id: SystemToolId, path: string) => {
    setDrafts((current) => ({ ...current, [id]: path }))
    setFilledId(id)
  }

  // 安装命令复制到剪贴板；图标短暂切成对勾作为反馈。
  const copyInstallCommand = async (id: SystemToolId, command: string) => {
    const copied = await copyTextToClipboard(command)
    if (!copied) {
      setError(t('settingsRuntime.systemToolCopyFailed'))
      return
    }
    setError(null)
    setCopiedId(id)
    window.setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1600)
  }

  const openInstallPage = async (url: string) => {
    setError(null)
    try {
      await window.electronAPI.openExternal(url)
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : String(openError))
    }
  }

  // 只在有意义的平台上显示：POSIX 上 pwsh / Windows Terminal / Docker Desktop 通常没有。
  if (capability?.hostPlatform === undefined && !detection) return null
  if (detection && detection.tools.length === 0) return null

  const busy = probing || Boolean(savingId) || Boolean(testingId)

  return (
    <section className="surface-card space-y-4 rounded-[24px] border px-6 py-6" style={{ borderColor: 'var(--color-border)' }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="section-label mb-2">{t('settingsRuntime.systemToolKicker')}</p>
          <h3 className="text-base font-semibold text-[color:var(--color-foreground)]">{t('settingsRuntime.systemToolTitle')}</h3>
          <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">{t('settingsRuntime.systemToolDescription')}</p>
        </div>
        <Button variant="outline" className="h-9 rounded-full px-3 text-xs" onClick={() => void refresh(true)} loading={probing} disabled={busy}>
          <RefreshCw className="h-3.5 w-3.5" />
          {t('settingsRuntime.systemToolDetectAll')}
        </Button>
      </div>

      {error && <p className="rounded-[16px] bg-[color:var(--color-destructive-background)]/60 px-4 py-3 text-xs leading-5 text-[color:var(--color-destructive)]">{error}</p>}

      <div className="space-y-2.5">
        {tools.map((tool) => {
          const draft = drafts[tool.id] ?? ''
          const saving = savingId === tool.id
          const testing = testingId === tool.id
          const filled = filledId === tool.id
          const result = results[tool.id]
          const testError = testErrors[tool.id]
          const detectedPath = tool.ok && isAbsoluteCommand(tool.command, detection?.platform) ? tool.command : null
          const pickablePaths = tool.candidates.filter((candidate) => candidate.available && candidate.source !== 'configured' && candidate.path !== detectedPath).slice(0, 4)
          const installGuide = systemToolInstallGuide(tool.id, hostPlatform)
          const installCommand = installGuide.command
          const installHomepage = installGuide.homepage
          const copied = copiedId === tool.id
          return (
            <div key={tool.id} className="rounded-[18px] border px-4 py-3" style={{ borderColor: 'var(--color-border)' }}>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-[color:var(--color-foreground)]">{t(TOOL_NAME_KEYS[tool.id])}</p>
                <span className={`inline-flex items-center gap-1 text-[11px] ${tool.ok ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-muted-foreground)]'}`}>
                  {tool.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <CircleAlert className="h-3.5 w-3.5" />}
                  {tool.ok ? t('settingsRuntime.systemToolReady') : t('settingsRuntime.systemToolMissing')}
                </span>
                {detectedPath ? (
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate rounded-full px-2 py-1 text-right text-[11px] text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                    onClick={() => fillDraft(tool.id, detectedPath)}
                    title={t('settingsRuntime.systemToolFillFromDetected')}
                    aria-label={t('settingsRuntime.systemToolFillFromDetected')}
                  >
                    {tool.command}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-right text-[11px] text-[color:var(--color-muted-foreground)]">{tool.command}</span>
                )}
              </div>
              <p className="mt-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t(sourceLabelKey(tool))}</p>
              {pickablePaths.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('settingsRuntime.systemToolDetectedPaths')}</span>
                  {pickablePaths.map((candidate) => (
                    <button key={candidate.path} type="button" onClick={() => fillDraft(tool.id, candidate.path)} className="quiet-control max-w-full truncate rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]" title={candidate.path}>
                      {candidate.path}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Input
                  value={draft}
                  onChange={(event) => {
                    const value = event.target.value
                    setDrafts((current) => ({ ...current, [tool.id]: value }))
                    setFilledId((current) => (current === tool.id ? null : current))
                  }}
                  className="h-9 min-w-0 flex-1"
                  placeholder={t('settingsRuntime.systemToolPathPlaceholder')}
                />
                <Button className="h-9 rounded-full px-3 text-xs" onClick={() => void save(tool.id, draft)} loading={saving} disabled={busy}>
                  {t('settingsRuntime.systemToolSave')}
                </Button>
                <Button variant="outline" className="h-9 rounded-full px-3 text-xs" onClick={() => void runTest(tool.id)} loading={testing} disabled={busy}>
                  {testing ? t('settingsRuntime.systemToolTesting') : t('settingsRuntime.systemToolTest')}
                </Button>
                <Button variant="ghost" size="icon" className="h-9 w-9 text-[color:var(--color-destructive)]" onClick={() => void save(tool.id, undefined)} disabled={busy || !tool.configuredPath} aria-label={t('settingsRuntime.systemToolClear')} title={t('settingsRuntime.systemToolClear')}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {(installCommand || installHomepage) && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[color:var(--color-muted-foreground)]">{t('settingsRuntime.systemToolInstall')}</span>
                  {installCommand && (
                    <>
                      <code className="min-w-0 max-w-full truncate rounded-full bg-[color:var(--color-background-sunken)] px-2 py-0.5 text-[11px] text-[color:var(--color-foreground)]" title={installCommand}>
                        {installCommand}
                      </code>
                      <button
                        type="button"
                        onClick={() => void copyInstallCommand(tool.id, installCommand)}
                        className="quiet-control inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]"
                        title={t('settingsRuntime.systemToolCopyCommand')}
                        aria-label={t('settingsRuntime.systemToolCopyCommand')}
                      >
                        {copied ? <Check className="h-3 w-3 text-[color:var(--color-success)]" /> : <Copy className="h-3 w-3" />}
                        <span>{copied ? t('settingsRuntime.systemToolCopied') : t('settingsRuntime.systemToolCopyCommand')}</span>
                      </button>
                    </>
                  )}
                  {installHomepage && (
                    <Button variant="outline" className="h-7 rounded-full px-2 text-[11px]" onClick={() => void openInstallPage(installHomepage)}>
                      <ExternalLink className="h-3 w-3" />
                      {t('settingsRuntime.systemToolDownloadPage')}
                    </Button>
                  )}
                </div>
              )}
              {filled && <p className="mt-1.5 text-[11px] leading-5 text-[color:var(--color-primary)]">{t('settingsRuntime.systemToolFilledHint')}</p>}
              {result && (
                <p className={`mt-1.5 flex flex-wrap items-center gap-1 text-[11px] leading-5 ${result.ok ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-destructive)]'}`}>
                  {result.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <CircleAlert className="h-3.5 w-3.5 shrink-0" />}
                  <span className="min-w-0 truncate">{describeTestResult(t, result)}</span>
                </p>
              )}
              {testError && <p className="mt-1.5 text-[11px] leading-5 text-[color:var(--color-destructive)]">{t('settingsRuntime.systemToolTestFailed', { message: testError })}</p>}
            </div>
          )
        })}
        {probing && tools.length === 0 && (
          <p className="flex items-center gap-2 rounded-[16px] bg-[color:var(--color-background-sunken)]/60 px-4 py-6 text-sm text-[color:var(--color-muted-foreground)]">
            <LoaderCircle className="h-4 w-4 animate-spin" />
            {t('settingsRuntime.systemToolDetecting')}
          </p>
        )}
      </div>
    </section>
  )
}

export { SystemToolsCard }
