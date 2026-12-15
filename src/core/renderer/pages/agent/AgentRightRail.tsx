import { Bot, FilePenLine, FilePlus2, FolderTree, Globe, Layers, SquareTerminal, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { AgentSessionRef } from '../../../shared/agentRuntime/types'
import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'
import type { ShellPoolSlotSnapshot } from '../../../shared/shellPool'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { useI18n } from '../../i18n'
import { AgentBrowserRail } from './AgentBrowserRail'
import { AgentOverviewRail } from './AgentOverviewRail'
import { renderAgentRequirementRailItems } from './AgentRequirementRail'
import { AgentShellRail } from './AgentShellRail'
import { type AgentWorkspaceFilesFocusRequest, AgentWorkspaceFilesRail } from './AgentWorkspaceFilesRail'
import { aggregateSessionChanges } from './agentRail.changes'
import type { AgentRailTab } from './agentRailTab'

type AgentRightRailProps = {
  tab: AgentRailTab
  onTabChange: (tab: AgentRailTab) => void
  projectId: string
  projectPath: string
  /** 当前会话的全部轮次（页面按 threadKey 匹配后的 activeTurns）；无会话传空数组。 */
  turns: LocalAgentRunDetail[]
  /** ACP 等外部会话引用：审阅详情据此走主进程外部备份 diff，而不是本机 run 改动日志。 */
  externalSessionRef?: AgentSessionRef | null
  selectedThreadId: string | null
  modelId: string
  dispatchBlockedHint: string | null
  onOpenThread: (threadId: string, targetProjectId?: string) => void
  onOpenPage: (requirementId?: string) => void
  /** 输入框附件点击：切到工作区文件 tab 后把文件/文件夹聚焦到指定位置。 */
  filesFocusRequest?: AgentWorkspaceFilesFocusRequest | null
  onFilesFocusConsumed?: (token: number) => void
}

/** Agent 右栏功能区：概览（需求/产出/审阅三分区）、工作区文件与实时 Shell 池。 */
export function AgentRightRail({ tab, onTabChange, projectId, projectPath, turns, externalSessionRef = null, selectedThreadId, modelId, dispatchBlockedHint, onOpenThread, onOpenPage, filesFocusRequest = null, onFilesFocusConsumed }: AgentRightRailProps) {
  const { t } = useI18n()

  const tabs: Array<{ value: AgentRailTab; label: string; icon: ReactNode }> = [
    { value: 'overview', label: t('localAgent.rail.tabOverview'), icon: <Layers className="h-3.5 w-3.5" strokeWidth={1.8} /> },
    { value: 'files', label: t('localAgent.rail.tabFiles'), icon: <FolderTree className="h-3.5 w-3.5" strokeWidth={1.8} /> },
    { value: 'shell', label: t('localAgent.rail.tabShell'), icon: <SquareTerminal className="h-3.5 w-3.5" strokeWidth={1.8} /> },
    { value: 'browser', label: t('localAgent.rail.tabBrowser'), icon: <Globe className="h-3.5 w-3.5" strokeWidth={1.8} /> },
  ]

  return (
    <section className="flex h-full min-h-0 w-full flex-col bg-[color:var(--color-card-solid)]">
      <div className="shrink-0 px-2.5 pb-1 pt-2.5">
        <div className="quiet-control flex items-center gap-0.5 rounded-full p-0.5" role="tablist" aria-label={t('localAgent.rail.tabsLabel')}>
          {tabs.map((item) => {
            const active = tab === item.value
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onTabChange(item.value)}
                className={`inline-flex min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-1.5 py-1 text-[11px] transition-colors ${active ? 'bg-primary text-white' : 'text-[color:var(--color-muted-foreground)] hover:text-[color:var(--color-foreground)]'}`}
              >
                {item.icon}
                <span className="min-w-0 truncate">{item.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {tab === 'overview' ? (
          <AgentOverviewRail
            key={`${projectId}:${selectedThreadId ?? 'none'}`}
            projectId={projectId}
            projectPath={projectPath}
            turns={turns}
            externalSessionRef={externalSessionRef}
            selectedThreadId={selectedThreadId}
            modelId={modelId}
            dispatchBlockedHint={dispatchBlockedHint}
            onOpenThread={onOpenThread}
            onOpenPage={onOpenPage}
          />
        ) : null}
        {tab === 'files' ? <AgentWorkspaceFilesRail key={projectId} projectId={projectId} projectPath={projectPath} focusRequest={filesFocusRequest} onFocusConsumed={onFilesFocusConsumed} /> : null}
        {tab === 'shell' ? <AgentShellRail projectId={projectId} /> : null}
        {tab === 'browser' ? <AgentBrowserRail projectId={projectId} threadId={selectedThreadId} /> : null}
      </div>
    </section>
  )
}

type CollapsedRailItemsInput = {
  tab: AgentRailTab
  requirementItems: RequirementSummary[]
  turns: LocalAgentRunDetail[]
  projectId: string
  /** 当前项目的常驻 Agent shell slots；Shell tab 折叠时显示前几个。 */
  shellSlots?: readonly ShellPoolSlotSnapshot[]
  onExpand: () => void
}

/**
 * 折叠轨条目：概览按「需求 → 产出 → 审阅」聚合（各区带自己的色系），最多 8 条；
 * Shell tab 列出前 3 个 slot。
 * 必须返回元素数组而不是组件节点——空列表要让 CollapsedSidebarRail 真的数到 0，只留展开按钮卡。
 */
export function renderAgentRightRailCollapsedItems({ tab, requirementItems, turns, projectId, shellSlots = [], onExpand }: CollapsedRailItemsInput): ReactNode[] {
  if (tab === 'files' || tab === 'browser') return []
  if (tab === 'shell') {
    return shellSlots.slice(0, 3).map((slot) => (
      <SidebarRailItem key={slot.slotKey} label={`${slot.shell} #${slot.slotId}`} tooltipSide="left" onClick={onExpand}>
        <Bot className={`h-3.5 w-3.5 ${slot.status === 'busy' ? 'text-[color:var(--color-primary)]' : slot.status === 'idle' ? 'text-[color:var(--color-success)]' : 'text-[color:var(--color-warning)]'}`} strokeWidth={1.8} />
      </SidebarRailItem>
    ))
  }
  const changes = aggregateSessionChanges(projectId, turns)
  const outputs = changes.filter((change) => change.kind === 'create' && !change.undone).slice(0, 3)
  // 与概览一致：产出已展示的新建文件不再在审阅里重复出现。
  const review = changes.filter((change) => !(change.kind === 'create' && !change.undone)).slice(0, 2)
  return [
    ...renderAgentRequirementRailItems(requirementItems.slice(0, 3), onExpand),
    ...outputs.map((change) => (
      <SidebarRailItem key={`out:${change.path}`} label={change.path} tooltipSide="left" onClick={onExpand}>
        <FilePlus2 className="h-3.5 w-3.5 text-[color:var(--color-success)]" strokeWidth={1.8} />
      </SidebarRailItem>
    )),
    ...review.map((change) => {
      const Icon = change.kind === 'create' ? FilePlus2 : change.kind === 'delete' ? Trash2 : FilePenLine
      return (
        <SidebarRailItem key={`rev:${change.path}`} label={change.path} tooltipSide="left" onClick={onExpand}>
          <Icon className="h-3.5 w-3.5 text-[color:var(--color-warning)]" strokeWidth={1.8} />
        </SidebarRailItem>
      )
    }),
  ]
}
