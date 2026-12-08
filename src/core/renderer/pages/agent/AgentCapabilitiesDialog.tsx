import { BookOpen, Check, ChevronDown, Copy, Folder, SquareTerminal, Workflow, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { LOCAL_AGENT_TOOL_DESCRIPTORS, type LocalAgentRunTaskToolMode } from '../../../shared/localAgent/types'
import type { AgentHookEnvelope, AgentHookFeishuNotifyEvent, AgentHookGatewayStatus } from '../../../shared/types'
import { ModalShell } from '../../components/ModalShell'
import { dropdownSurfaceClassName, dropdownSurfaceStyle, resolveDropdownFallbackRect, resolveDropdownZIndex, useDropdownLayer } from '../../components/ui/dropdown'
import { useEffectiveTheme } from '../../hooks/useEffectiveTheme'
import { useI18n, useLocale } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { type AgentSkillPreview, type AgentSkillPreviewFile, buildAgentSkillPreviews, groupAgentSkillFilesByFolder } from './agentSkillPreview'

type AgentCapabilitiesDialogProps = {
  open: boolean
  onClose: () => void
  /** 跳转「设置 → 钩子」：由页面层走跨窗口导航，独立 Agents 窗口内没有 /settings 路由。 */
  onOpenSettings?: () => void
}

type CapabilityTab = 'skills' | 'tools' | 'hooks'

const SOURCE_ORDER = ['builtin', 'app', 'external'] as const

const SKILL_ICONS = {
  yscene: Workflow,
  'transcript-import': BookOpen,
  'run-tasks': SquareTerminal,
} as const

type ToolAvailabilityInput = {
  browserEnabled: boolean
  browserTrusted: boolean
  pageScript: boolean
  runTaskToolMode: LocalAgentRunTaskToolMode
}

type ToolAvailabilityState = 'available' | 'reserved' | 'off' | 'trusted' | 'page-script' | 'classic' | 'hidden'

/** 与主进程的下发规则一致：只看新会话实际会拿到的工具面，旧会话兼容/模式未选的工具不计入已启用。 */
function toolAvailability(tool: (typeof LOCAL_AGENT_TOOL_DESCRIPTORS)[number], input: ToolAvailabilityInput): ToolAvailabilityState {
  if (!tool.available) return 'reserved'
  if (tool.classic) return 'classic'
  if (tool.runTaskMode && tool.runTaskMode !== input.runTaskToolMode) return 'hidden'
  if (tool.name.startsWith('browser_') && !input.browserEnabled) return 'off'
  if (tool.requiresBrowserTrust && !input.browserTrusted) return 'trusted'
  if (tool.requiresPageScript && !input.pageScript) return 'page-script'
  return 'available'
}

const TOOL_STATE_LABEL_KEY: Record<ToolAvailabilityState, string> = {
  available: 'localAgent.available',
  reserved: 'localAgent.reserved',
  off: 'localAgent.capabilitiesDisabled',
  trusted: 'localAgent.capabilitiesNeedsTrusted',
  'page-script': 'localAgent.capabilitiesNeedsPageScript',
  classic: 'localAgent.capabilitiesClassic',
  hidden: 'localAgent.capabilitiesNotDispatched',
}

function badgeClass(state: ToolAvailabilityState): string {
  if (state === 'available') return 'bg-[color:var(--color-success)]/15 text-[color:var(--color-success)]'
  if (state === 'off' || state === 'trusted') return 'bg-[color:var(--color-warning)]/15 text-[color:var(--color-warning)]'
  return 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]'
}

function SegmentedTab({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium transition-colors ${active ? 'bg-[color:var(--color-card)] text-[color:var(--color-foreground)] shadow-sm' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
    >
      {label}
    </button>
  )
}

function SkillFileChip({ file, active, onClick }: { file: AgentSkillPreviewFile; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex h-6 max-w-full items-center rounded-full px-2.5 font-mono text-[10px] transition-colors ${
        active ? 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'
      }`}
    >
      <span className="truncate">{file.label}</span>
    </button>
  )
}

const FILE_CHIP_ACTIVE_CLASS = 'bg-[color:var(--color-accent)] text-[color:var(--color-foreground)]'
const FILE_CHIP_IDLE_CLASS = 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'

function SkillFolderChip({ folder, files, activeFile, onSelectFile }: { folder: string; files: AgentSkillPreviewFile[]; activeFile: AgentSkillPreviewFile | null; onSelectFile: (file: AgentSkillPreviewFile) => void }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  const { layout } = useDropdownLayer({ open, onClose: close, triggerRef, contentRef, preferredMaxHeight: 280, minWidth: 220, matchTriggerWidth: false })
  const activeInFolder = files.find((file) => file.path === activeFile?.path) ?? null
  const relativeLabel = (file: AgentSkillPreviewFile) => file.label.slice(folder.length + 1)

  // 弹窗自身也监听 Esc：这里在 window 捕获阶段截住，只收卡片，不把能力弹窗一起关掉。
  useEffect(() => {
    if (!open) return
    const handleKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
    }
    window.addEventListener('keydown', handleKeyDownCapture, true)
    return () => window.removeEventListener('keydown', handleKeyDownCapture, true)
  }, [open])

  const fallbackRect = resolveDropdownFallbackRect(triggerRef)
  const contentZIndex = resolveDropdownZIndex()
  const maxHeight = layout?.maxHeight ?? 280

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={`inline-flex h-6 max-w-full items-center gap-1 rounded-full px-2.5 font-mono text-[10px] transition-colors ${open || activeInFolder ? FILE_CHIP_ACTIVE_CLASS : FILE_CHIP_IDLE_CLASS}`}
      >
        <Folder className="h-3 w-3 shrink-0" strokeWidth={1.8} />
        <span className="truncate">{activeInFolder ? `${folder}/${relativeLabel(activeInFolder)}` : `${folder} · ${files.length}`}</span>
        <ChevronDown className={`h-2.5 w-2.5 shrink-0 opacity-70 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} strokeWidth={2} />
      </button>
      {open
        ? createPortal(
            <div
              ref={contentRef}
              role="listbox"
              aria-label={folder}
              tabIndex={-1}
              onPointerDown={(event) => event.stopPropagation()}
              className={dropdownSurfaceClassName}
              style={{
                ...dropdownSurfaceStyle,
                ...(contentZIndex !== undefined ? { zIndex: contentZIndex } : {}),
                top: layout?.top ?? fallbackRect.top,
                left: layout?.left ?? fallbackRect.left,
                width: layout?.width ?? Math.max(220, fallbackRect.width),
                maxHeight,
                visibility: layout ? 'visible' : 'hidden',
              }}
            >
              <div className="overflow-auto" style={{ maxHeight: Math.max(0, maxHeight - 12) }}>
                {files.map((file) => {
                  const selected = file.path === activeFile?.path
                  return (
                    <button
                      key={file.path}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectFile(file)
                        setOpen(false)
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-[13px] px-3 py-2 text-left outline-none transition-colors ${selected ? 'bg-[color:var(--color-primary)]/12' : 'hover:bg-[color:var(--color-accent)]'}`}
                    >
                      <span className="min-w-0 truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{relativeLabel(file)}</span>
                      {selected ? <Check className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" strokeWidth={2.2} /> : null}
                    </button>
                  )
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

function SkillsPanel({
  previews,
  activeSkill,
  activeFile,
  copied,
  onSelectSkill,
  onSelectFile,
  onCopy,
}: {
  previews: AgentSkillPreview[]
  activeSkill: AgentSkillPreview | null
  activeFile: AgentSkillPreviewFile | null
  copied: boolean
  onSelectSkill: (skill: AgentSkillPreview) => void
  onSelectFile: (file: AgentSkillPreviewFile) => void
  onCopy: () => void
}) {
  const { t } = useI18n()
  const themeMode = useEffectiveTheme()
  const previewRootRef = useRef<HTMLDivElement | null>(null)
  const fileGroups = useMemo(() => groupAgentSkillFilesByFolder(activeSkill?.files ?? []), [activeSkill])
  const components = useMemo(
    () =>
      createMarkdownComponents({
        projectPath: '',
        activeRelativePath: null,
        themeMode,
        enableMarkdownSyntaxHighlight: true,
      }),
    [themeMode],
  )

  useEffect(() => {
    if (!activeFile) return
    previewRootRef.current?.scrollTo({ top: 0 })
  }, [activeFile])

  return (
    <div className="grid h-full min-h-0 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-3 sm:grid-cols-[280px_minmax(0,1fr)] sm:grid-rows-1">
      <div className="min-h-0 space-y-1.5 overflow-y-auto pr-1">
        {previews.map((skill) => {
          const selected = skill.id === activeSkill?.id
          const SkillIcon = SKILL_ICONS[skill.id]
          return (
            <button
              key={skill.id}
              type="button"
              onClick={() => onSelectSkill(skill)}
              className={`flex w-full items-start gap-2.5 rounded-[14px] border px-3 py-2.5 text-left transition-colors ${selected ? 'border-[color:var(--color-primary)]/30 bg-[color:var(--color-accent)]/70' : 'border-[color:var(--color-border)]/60 hover:bg-[color:var(--color-accent)]/40'}`}
            >
              <span className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] ${selected ? 'bg-[color:var(--color-primary)]/10 text-[color:var(--color-primary)]' : 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]'}`}>
                <SkillIcon className="h-3.5 w-3.5" strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-semibold text-[color:var(--color-foreground)]">{skill.title}</span>
                <span className="mt-0.5 block line-clamp-2 text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{skill.description}</span>
                <span className="mt-1.5 inline-flex rounded-full bg-[color:var(--color-card)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.capabilitiesOnDemand')}</span>
              </span>
            </button>
          )
        })}
      </div>

      <div className="flex min-h-0 flex-col overflow-hidden rounded-[18px] border border-[color:var(--color-border)]/70 bg-[color:var(--color-card)]">
        {activeSkill && activeFile ? (
          <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[color:var(--color-border)]/60 px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold text-[color:var(--color-foreground)]">{activeSkill.title}</div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{activeFile.path}</div>
              </div>
              <button type="button" onClick={onCopy} className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-[color:var(--color-accent)]/70 px-2.5 text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
                {copied ? <Check className="h-3.5 w-3.5 text-[color:var(--color-success)]" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />}
                {copied ? t('common.copied') : t('common.copy')}
              </button>
            </div>
            {activeSkill.files.length > 1 ? (
              <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[color:var(--color-border)]/60 px-4 py-2">
                {fileGroups.map((group) =>
                  group.folder === null ? (
                    group.files.map((file) => <SkillFileChip key={file.path} file={file} active={file.path === activeFile.path} onClick={() => onSelectFile(file)} />)
                  ) : (
                    <SkillFolderChip key={`${activeSkill.id}:${group.folder}`} folder={group.folder} files={group.files} activeFile={activeFile} onSelectFile={onSelectFile} />
                  ),
                )}
              </div>
            ) : null}
            <div ref={previewRootRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <article className="code-markdown-content text-sm leading-6">
                <MarkdownPreviewSurface content={activeFile.content} components={components} forceRenderAllBlocks previewRootRef={previewRootRef} />
              </article>
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center px-4 text-xs text-[color:var(--color-muted-foreground)]">{t('localAgent.capabilitiesSkillsEmpty')}</div>
        )}
      </div>
    </div>
  )
}

function ToolsPanel({ availabilityInput }: { availabilityInput: ToolAvailabilityInput }) {
  const { t } = useI18n()
  return (
    <div className="h-full min-h-0 overflow-y-auto pr-1">
      <div className="space-y-5">
        {SOURCE_ORDER.map((source) => {
          const tools = LOCAL_AGENT_TOOL_DESCRIPTORS.filter((tool) => tool.source === source)
          if (tools.length === 0) return null
          const available = tools.filter((tool) => toolAvailability(tool, availabilityInput) === 'available').length
          return (
            <section key={source}>
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">
                {t(`localAgent.toolSources.${source}`)}
                <span className="ml-1.5 font-normal normal-case tracking-normal tabular-nums">
                  {available}/{tools.length}
                </span>
              </h3>
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {tools.map((tool) => {
                  const state = toolAvailability(tool, availabilityInput)
                  return (
                    <div key={tool.name} className={`rounded-[14px] border px-3 py-2.5 ${state === 'available' ? 'border-[color:var(--color-border)]/60 bg-[color:var(--color-card)]' : 'border-[color:var(--color-border)]/40 bg-[color:var(--color-card)]/40 opacity-75'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0 truncate text-xs font-medium text-[color:var(--color-foreground)]">{t(`localAgent.tools.${tool.name}.title`)}</span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${badgeClass(state)}`}>{t(TOOL_STATE_LABEL_KEY[state])}</span>
                      </div>
                      <code className="mt-1 block truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{tool.name}</code>
                      <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{t(`localAgent.tools.${tool.name}.description`)}</p>
                      {state === 'available' && (tool.parallelizable || tool.requiresVision) ? (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {tool.parallelizable ? <span className="rounded-full bg-[color:var(--color-accent)]/70 px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.parallelizable')}</span> : null}
                          {tool.requiresVision ? <span className="rounded-full bg-[color:var(--color-accent)]/70 px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.visionRequired')}</span> : null}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}

const HOOK_EVENT_ROWS: Array<{ event: AgentHookFeishuNotifyEvent; code: string; labelKey: string }> = [
  { event: 'question', code: 'AskUser', labelKey: 'localAgent.hooksEventQuestion' },
  { event: 'permission-request', code: 'PermissionRequest', labelKey: 'localAgent.hooksEventApproval' },
  { event: 'stop', code: 'Stop', labelKey: 'localAgent.hooksEventCompleted' },
  { event: 'stop-failure', code: 'StopFailure', labelKey: 'localAgent.hooksEventFailed' },
  { event: 'session-end', code: 'RunCancelled', labelKey: 'localAgent.hooksEventEnded' },
]

function ChannelPill({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium ${on ? 'bg-[color:var(--color-success)]/15 text-[color:var(--color-success)]' : 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-[color:var(--color-success)]' : 'bg-[color:var(--color-muted-foreground)]/60'}`} />
      {label}
    </span>
  )
}

function EventBadge({ on, label }: { on: boolean; label: string }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${on ? 'bg-[color:var(--color-primary)]/12 text-[color:var(--color-primary)]' : 'text-[color:var(--color-muted-foreground)]/50 line-through decoration-[1px]'}`}>{label}</span>
}

function HooksPanel({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const { t } = useI18n()
  const agentHooks = useAppStore((state) => state.config.agentHooks)
  const [status, setStatus] = useState<AgentHookGatewayStatus | null>(null)
  const [recentEvents, setRecentEvents] = useState<AgentHookEnvelope[]>([])

  useEffect(() => {
    let alive = true
    void window.electronAPI
      .getAgentHookStatus()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch(() => undefined)
    void window.electronAPI
      .getAgentHookRecentEvents()
      .then((events) => {
        if (alive) setRecentEvents(events.slice(0, 6))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const ingestEnabled = agentHooks?.localAgent?.enabled !== false
  const desktop = agentHooks?.desktop
  const feishu = agentHooks?.feishu
  const desktopEnabled = desktop?.enabled !== false
  const feishuEnabled = Boolean(feishu?.enabled)
  const desktopEvents: AgentHookFeishuNotifyEvent[] = desktop?.notifyOn ?? ['question', 'permission-request']
  // 与主进程 FeishuNotifier 一致：permission-request 始终参与飞书通知。
  const feishuEvents = new Set<AgentHookFeishuNotifyEvent>([...(feishu?.notifyOn ?? []), 'permission-request'])

  return (
    <div className="h-full min-h-0 overflow-y-auto pr-1">
      <div className="space-y-5">
        <section>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.hooksChannelsTitle')}</h3>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="rounded-[14px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.hooksIngestTitle')}</span>
                <ChannelPill on={ingestEnabled} label={ingestEnabled ? t('localAgent.hooksOn') : t('localAgent.hooksOff')} />
              </div>
              <p className="mt-1.5 line-clamp-2 text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.hooksIngestDescription')}</p>
            </div>
            <div className="rounded-[14px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.hooksDesktopTitle')}</span>
                <ChannelPill on={desktopEnabled} label={desktopEnabled ? t('localAgent.hooksOn') : t('localAgent.hooksOff')} />
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {HOOK_EVENT_ROWS.filter((row) => desktopEnabled && desktopEvents.includes(row.event)).map((row) => (
                  <span key={row.event} className="rounded-full bg-[color:var(--color-accent)]/70 px-2 py-0.5 text-[10px] text-[color:var(--color-muted-foreground)]">
                    {t(row.labelKey)}
                  </span>
                ))}
                {!(desktopEnabled && desktopEvents.length > 0) ? <span className="text-[11px] text-[color:var(--color-muted-foreground)]/70">{t('localAgent.hooksNone')}</span> : null}
              </div>
            </div>
            <div className="rounded-[14px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-card)] px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[color:var(--color-foreground)]">{t('localAgent.hooksFeishuTitle')}</span>
                <ChannelPill on={feishuEnabled} label={feishuEnabled ? t('localAgent.hooksOn') : t('localAgent.hooksOff')} />
              </div>
              <div className="mt-1.5 truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{feishuEnabled && feishu?.receiveId ? `${feishu.receiveIdType}: ${feishu.receiveId}` : t('localAgent.hooksFeishuNotConfigured')}</div>
            </div>
          </div>
        </section>

        <section>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.hooksMatrixTitle')}</h3>
          <div className="mt-2 space-y-1.5">
            {HOOK_EVENT_ROWS.map((row) => (
              <div key={row.event} className={`flex items-center justify-between gap-3 rounded-[14px] border border-[color:var(--color-border)]/60 px-3 py-2 ${ingestEnabled ? 'bg-[color:var(--color-card)]' : 'bg-[color:var(--color-card)]/40 opacity-70'}`}>
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-[color:var(--color-foreground)]">{t(row.labelKey)}</div>
                  <code className="mt-0.5 block truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{row.code}</code>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <EventBadge on={ingestEnabled && desktopEnabled && desktopEvents.includes(row.event)} label={t('localAgent.hooksDesktopShort')} />
                  <EventBadge on={ingestEnabled && feishuEnabled && feishuEvents.has(row.event)} label={t('localAgent.hooksFeishuShort')} />
                </div>
              </div>
            ))}
          </div>
          {!ingestEnabled ? <p className="mt-2 text-[11px] leading-4 text-[color:var(--color-warning)]">{t('localAgent.hooksIngestOffHint')}</p> : null}
        </section>

        <section>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('localAgent.hooksRecentTitle')}</h3>
            {status?.running ? <span className="truncate font-mono text-[10px] text-[color:var(--color-muted-foreground)]">{status.url}</span> : <ChannelPill on={false} label={t('localAgent.hooksGatewayStopped')} />}
          </div>
          {recentEvents.length === 0 ? (
            <div className="mt-2 rounded-[14px] border border-[color:var(--color-border)]/50 px-3 py-4 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.hooksNoEvents')}</div>
          ) : (
            <div className="mt-2 space-y-1">
              {recentEvents.map((event) => (
                <div key={event.eventId} className="flex items-center justify-between gap-3 rounded-[12px] bg-[color:var(--color-accent)]/50 px-3 py-1.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 rounded-full bg-[color:var(--color-card)] px-2 py-0.5 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{event.provider === 'local-agent' ? t('localAgent.hooksProviderBuiltin') : event.provider}</span>
                    <span className="truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{event.providerEvent}</span>
                  </div>
                  <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{new Date(event.receivedAt).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        {onOpenSettings ? (
          <div className="flex items-center justify-end pb-1">
            <button type="button" onClick={onOpenSettings} className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[color:var(--color-accent)]/70 px-3 text-[11px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]">
              {t('localAgent.hooksOpenSettings')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function AgentCapabilitiesDialog({ open, onClose, onOpenSettings }: AgentCapabilitiesDialogProps) {
  const { t } = useI18n()
  const locale = useLocale()
  const browserEnabled = useAppStore((state) => state.localAgentConfig.browser.enabled)
  const browserTrusted = useAppStore((state) => state.localAgentConfig.browser.trustedMode)
  const pageScript = useAppStore((state) => state.localAgentConfig.browser.pageScript)
  const runTaskToolMode = useAppStore((state) => state.localAgentConfig.runTaskTools)
  const agentHooks = useAppStore((state) => state.config.agentHooks)
  const previews = useMemo(() => buildAgentSkillPreviews(locale), [locale])
  const availabilityInput = useMemo<ToolAvailabilityInput>(() => ({ browserEnabled, browserTrusted, pageScript, runTaskToolMode }), [browserEnabled, browserTrusted, pageScript, runTaskToolMode])
  const toolCounts = useMemo(() => {
    let enabled = 0
    for (const tool of LOCAL_AGENT_TOOL_DESCRIPTORS) {
      if (toolAvailability(tool, availabilityInput) === 'available') enabled += 1
    }
    return { enabled, total: LOCAL_AGENT_TOOL_DESCRIPTORS.length }
  }, [availabilityInput])
  const hooksEnabled = agentHooks?.localAgent?.enabled !== false
  const [tab, setTab] = useState<CapabilityTab>('skills')
  const [skillId, setSkillId] = useState<string | null>(null)
  const [filePath, setFilePath] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  const activeSkill = previews.find((skill) => skill.id === skillId) ?? previews[0] ?? null
  const activeFile = activeSkill?.files.find((file) => file.path === filePath) ?? activeSkill?.files.find((file) => file.path === activeSkill.entryPath) ?? activeSkill?.files[0] ?? null

  useEffect(() => {
    if (!open) return
    setTab('skills')
    setCopied(false)
    setSkillId(previews[0]?.id ?? null)
    setFilePath(null)
  }, [open, previews])

  useEffect(
    () => () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    },
    [],
  )

  const handleCopy = () => {
    if (!activeFile) return
    void navigator.clipboard.writeText(activeFile.content).then(() => {
      setCopied(true)
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <ModalShell open={open} onClose={onClose} widthClassName="max-w-[920px]" ariaLabel={t('localAgent.capabilities')}>
      <div className="flex flex-col overflow-hidden" style={{ height: 'min(78vh, 680px)' }}>
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[color:var(--color-border)] pb-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-[-0.02em] text-[color:var(--color-foreground)]">{t('localAgent.capabilities')}</h2>
            <p className="mt-1 text-xs leading-5 text-[color:var(--color-muted-foreground)]">
              {t('localAgent.capabilitiesSummary', {
                skillCount: String(previews.length),
                toolEnabled: String(toolCounts.enabled),
                toolTotal: String(toolCounts.total),
                hooksState: t(hooksEnabled ? 'localAgent.capabilitiesHooksOn' : 'localAgent.capabilitiesHooksOff'),
              })}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div role="tablist" aria-label={t('localAgent.capabilities')} className="inline-flex items-center rounded-full bg-[color:var(--color-accent)]/60 p-0.5">
              <SegmentedTab active={tab === 'skills'} onClick={() => setTab('skills')} label={`${t('localAgent.capabilitiesSkills')} ${previews.length}`} />
              <SegmentedTab active={tab === 'tools'} onClick={() => setTab('tools')} label={`${t('localAgent.capabilitiesTools')} ${LOCAL_AGENT_TOOL_DESCRIPTORS.length}`} />
              <SegmentedTab active={tab === 'hooks'} onClick={() => setTab('hooks')} label={t('localAgent.capabilitiesHooks')} />
            </div>
            <button type="button" onClick={onClose} aria-label={t('common.close')} className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
              <X className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden pt-4">
          {tab === 'skills' ? (
            <SkillsPanel
              previews={previews}
              activeSkill={activeSkill}
              activeFile={activeFile}
              copied={copied}
              onSelectSkill={(skill) => {
                setCopied(false)
                setSkillId(skill.id)
                setFilePath(skill.entryPath)
              }}
              onSelectFile={(file) => {
                setCopied(false)
                setFilePath(file.path)
              }}
              onCopy={handleCopy}
            />
          ) : tab === 'hooks' ? (
            <HooksPanel onOpenSettings={onOpenSettings} />
          ) : (
            <ToolsPanel availabilityInput={availabilityInput} />
          )}
        </div>
      </div>
    </ModalShell>
  )
}
