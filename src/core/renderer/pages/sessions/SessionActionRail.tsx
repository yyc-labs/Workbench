import { ArrowDownToLine, ArrowLeftRight, Check, ClipboardCopy, Copy, FileText, FolderOpen, Layers, Loader2, RefreshCw, ScrollText, SendHorizontal } from 'lucide-react'
import { type MutableRefObject, type ReactNode, type RefCallback, useEffect, useRef, useState } from 'react'
import type { AgentHistoryProviderInfo } from '../../../shared/types/agentHistoryProviders'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { HandoffRecordsCard } from './HandoffRecordsCard'
import { sessionAgentIcon } from './sessionAgentMeta'
import { ToolbarPopover } from './ToolbarPopover'

interface SessionActionRailProps {
  projectId: string
  agentFilter: string
  agentOptions: ReadonlyArray<{ value: string; label: string }>
  providers: readonly AgentHistoryProviderInfo[]
  onAgentFilterChange: (value: string) => void
  /** 待确认的转交数，徽标打在「转交记录」按钮上。 */
  awaitingHandoffs: number
  /** 扫描刷新（原头部悬浮卡入口，用户要求并入 rail）。 */
  status: 'loading' | 'ready' | 'error'
  hasRemoteUpdate: boolean
  scannedAt: string | null
  onRefresh: () => void
  /** 转交卡片是否展开（卡片本体由面板层挂在 rail 按钮左侧，这里只提供锚点与高亮）。 */
  handoffOpen: boolean
  onHandoffAnchor: (element: HTMLButtonElement | null) => void
  /** 当前选中会话；未选中时动作按钮保留但置灰，避免 rail 高度随选择跳动。 */
  sessionActions?: {
    onOpenHandoff: () => void
    onCopyPath: () => void
    copyPathState: 'idle' | 'copied' | 'failed'
    /** 选择截断摘要或完整全文后再打包复制。 */
    onCopyHandoff: (variant: 'digest' | 'full') => void
    copyHandoffState: 'idle' | 'working' | 'copied' | 'failed'
    onOpenFolder: () => void
  }
  /** 切会话时收起复制卡片，避免弹层停在旧会话的上下文里。 */
  selectedSessionKey?: string | null
}

type RailButtonState = 'idle' | 'copied' | 'failed' | 'working'

interface RailButtonProps {
  label: string
  tip?: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  badge?: boolean
  state?: RailButtonState
  /** 覆盖默认配色（如「有远端更新」的蓝底刷新）。 */
  tone?: 'primary'
  btnRef?: RefCallback<HTMLButtonElement> | MutableRefObject<HTMLButtonElement | null>
  children: ReactNode
}

function RailButton({ label, tip, onClick, disabled = false, active = false, badge = false, state, tone, btnRef, children }: RailButtonProps) {
  const resolvedTone = active
    ? 'bg-primary text-white shadow-sm hover:bg-primary-hover'
    : disabled
      ? 'cursor-not-allowed opacity-40 text-[color:var(--color-muted-foreground)]'
      : tone === 'primary'
        ? 'text-primary hover:text-primary'
        : state === 'copied'
          ? 'bg-[color:var(--color-accent)]/70 text-[color:var(--color-primary)]'
          : state === 'failed'
            ? 'text-[color:var(--color-destructive)]'
            : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/60 hover:text-[color:var(--color-foreground)]'
  const button = (
    <button ref={btnRef} type="button" disabled={disabled} onClick={onClick} className={`inline-flex w-12 shrink-0 flex-col items-center gap-0.5 rounded-2xl px-1 py-1.5 text-[10px] leading-none transition-colors ${resolvedTone}`}>
      <span className="relative inline-flex">
        {children}
        {badge && <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-primary" />}
      </span>
      <span className="max-w-full truncate">{label}</span>
    </button>
  )
  return tip ? (
    <Tooltip content={tip} side="left">
      {button}
    </Tooltip>
  ) : (
    button
  )
}

/**
 * 页面右侧常驻操作列：转交组（转交卡片 + 复制转交内容）置顶，其下 筛选（弹卡选择）/转交记录（弹卡）/刷新，末了 复制路径/打开文件夹。
 * 图标下带短文字标签，整组悬浮在详情面板内部右缘、垂直居中（不占网格列）。
 */
export function SessionActionRail({ projectId, agentFilter, agentOptions, providers, onAgentFilterChange, awaitingHandoffs, status, hasRemoteUpdate, scannedAt, onRefresh, handoffOpen, onHandoffAnchor, sessionActions, selectedSessionKey }: SessionActionRailProps) {
  const { t, formatDateTime } = useI18n()
  const [filterOpen, setFilterOpen] = useState(false)
  const [recordsOpen, setRecordsOpen] = useState(false)
  const [copyCardOpen, setCopyCardOpen] = useState(false)
  const filterAnchorRef = useRef<HTMLButtonElement | null>(null)
  const recordsAnchorRef = useRef<HTMLButtonElement | null>(null)
  const copyAnchorRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    setCopyCardOpen(false)
  }, [selectedSessionKey])

  const copyOptions: { variant: 'digest' | 'full'; icon: ReactNode; title: string; description: string }[] = [
    { variant: 'digest', icon: <FileText className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />, title: t('agentHistory.copyHandoffDigest'), description: t('agentHistory.copyHandoffDigestDesc') },
    { variant: 'full', icon: <ScrollText className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />, title: t('agentHistory.copyHandoffFull'), description: t('agentHistory.copyHandoffFullDesc') },
  ]
  const FilterIcon = agentFilter === 'all' ? Layers : sessionAgentIcon(agentFilter, providers)
  const refreshTip = hasRemoteUpdate ? t('agentHistory.remoteUpdate') : scannedAt ? t('agentHistory.lastScan', { time: formatDateTime(scannedAt) }) : t('agentHistory.refresh')

  return (
    <div className="absolute right-7 top-1/2 z-20 flex max-h-[86%] -translate-y-1/2 justify-center">
      <div role="group" aria-label={t('agentHistory.filterByAgent')} className="flex flex-col gap-1 rounded-[22px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] px-1.5 py-2 shadow-[var(--shadow-popover)] backdrop-blur-md">
        <RailButton btnRef={onHandoffAnchor} label={t('agentHistory.rail.handoff')} tip={t('agentHistory.handoff')} disabled={!sessionActions} active={handoffOpen} onClick={() => sessionActions?.onOpenHandoff()}>
          <SendHorizontal className="h-4 w-4" strokeWidth={1.8} />
        </RailButton>
        <RailButton
          btnRef={copyAnchorRef}
          label={t('agentHistory.rail.copyHandoff')}
          tip={sessionActions?.copyHandoffState === 'working' ? t('agentHistory.copyHandoffWorking') : sessionActions?.copyHandoffState === 'copied' ? t('agentHistory.copyHandoffDone') : sessionActions?.copyHandoffState === 'failed' ? t('agentHistory.copyFailed') : t('agentHistory.copyHandoff')}
          disabled={!sessionActions || sessionActions.copyHandoffState === 'working'}
          active={copyCardOpen}
          state={sessionActions?.copyHandoffState}
          onClick={() => setCopyCardOpen((open) => !open)}
        >
          {sessionActions?.copyHandoffState === 'working' ? <Loader2 className="h-4 w-4 animate-spin" /> : sessionActions?.copyHandoffState === 'copied' ? <Check className="h-4 w-4" /> : <ClipboardCopy className="h-4 w-4" />}
        </RailButton>
        <span className="mx-1.5 my-1 h-px shrink-0 bg-[color:var(--color-border)]/60" aria-hidden="true" />
        <RailButton btnRef={filterAnchorRef} label={t('agentHistory.rail.filter')} tip={t('agentHistory.filterByAgent')} active={filterOpen} onClick={() => setFilterOpen((open) => !open)}>
          <FilterIcon className="h-4 w-4" strokeWidth={1.8} />
        </RailButton>
        <RailButton btnRef={recordsAnchorRef} label={t('agentHistory.rail.records')} active={recordsOpen} badge={awaitingHandoffs > 0} onClick={() => setRecordsOpen((open) => !open)}>
          <ArrowLeftRight className="h-4 w-4" strokeWidth={1.8} />
        </RailButton>
        <RailButton label={t('agentHistory.refresh')} tip={refreshTip} tone={hasRemoteUpdate ? 'primary' : undefined} onClick={onRefresh}>
          {status === 'loading' ? <RefreshCw className="h-4 w-4 animate-spin" strokeWidth={1.8} /> : hasRemoteUpdate ? <ArrowDownToLine className="h-4 w-4" strokeWidth={1.8} /> : <RefreshCw className="h-4 w-4" strokeWidth={1.8} />}
        </RailButton>
        <RailButton
          label={t('agentHistory.rail.path')}
          tip={sessionActions?.copyPathState === 'copied' ? t('agentHistory.copied') : sessionActions?.copyPathState === 'failed' ? t('agentHistory.copyFailed') : t('agentHistory.copyPath')}
          disabled={!sessionActions}
          state={sessionActions?.copyPathState}
          onClick={() => sessionActions?.onCopyPath()}
        >
          {sessionActions?.copyPathState === 'copied' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
        </RailButton>
        <RailButton label={t('agentHistory.rail.folder')} tip={t('agentHistory.openFolder')} disabled={!sessionActions} onClick={() => sessionActions?.onOpenFolder()}>
          <FolderOpen className="h-4 w-4" strokeWidth={1.8} />
        </RailButton>
      </div>

      <ToolbarPopover placement="left-top" open={filterOpen} onClose={() => setFilterOpen(false)} anchorRef={filterAnchorRef} width={240} maxHeight={420}>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <p className="px-2 py-1 text-[13px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.filterCard.title')}</p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {agentOptions.map((option) => {
              const active = option.value === agentFilter
              const Icon = option.value === 'all' ? Layers : sessionAgentIcon(option.value, providers)
              return (
                <li key={option.value}>
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      onAgentFilterChange(option.value)
                      setFilterOpen(false)
                    }}
                    className={`flex w-full items-center gap-2 rounded-[11px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${active ? 'bg-[color:var(--color-accent)] font-medium text-[color:var(--color-foreground)]' : 'text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)]/50 hover:text-[color:var(--color-foreground)]'}`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.8} />
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {active && <Check className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-primary)]" />}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      </ToolbarPopover>

      <ToolbarPopover placement="left-top" open={copyCardOpen} onClose={() => setCopyCardOpen(false)} anchorRef={copyAnchorRef} width={300} maxHeight={420}>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <p className="px-2 py-1 text-[13px] font-semibold text-[color:var(--color-foreground)]">{t('agentHistory.rail.copyHandoff')}</p>
          <p className="px-2 pb-1 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{t('agentHistory.copyHandoffChoose')}</p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {copyOptions.map((option) => (
              <li key={option.variant}>
                <button
                  type="button"
                  onClick={() => {
                    setCopyCardOpen(false)
                    sessionActions?.onCopyHandoff(option.variant)
                  }}
                  className="flex w-full items-start gap-2 rounded-[11px] px-2.5 py-2 text-left transition-colors hover:bg-[color:var(--color-accent)]/50"
                >
                  <span className="mt-0.5 text-[color:var(--color-muted-foreground)]">{option.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[12.5px] font-medium text-[color:var(--color-foreground)]">{option.title}</span>
                    <span className="mt-0.5 block text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{option.description}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </ToolbarPopover>

      <ToolbarPopover placement="left-top" open={recordsOpen} onClose={() => setRecordsOpen(false)} anchorRef={recordsAnchorRef} width={420} maxHeight={560}>
        <HandoffRecordsCard projectId={projectId} />
      </ToolbarPopover>
    </div>
  )
}
