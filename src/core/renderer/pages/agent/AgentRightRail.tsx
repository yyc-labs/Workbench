import { FilePenLine, FilePlus2, FolderTree, ListChecks } from 'lucide-react'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { SidebarRailItem } from '../../components/project-sidebar/CollapsedSidebarRail'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { isOpenRequirementStatus } from '../requirements/requirementPage.utils'
import { AgentChangesRail } from './AgentChangesRail'
import { AgentOutputsRail } from './AgentOutputsRail'
import { AgentRequirementRail, renderAgentRequirementRailItems } from './AgentRequirementRail'
import { AgentWorkspaceFilesRail, type AgentWorkspaceFilesFocusRequest } from './AgentWorkspaceFilesRail'
import { aggregateSessionChanges } from './agentRail.changes'
import type { AgentRailTab } from './agentRailTab'

const EMPTY_SUMMARIES: RequirementSummary[] = []

type AgentRightRailProps = {
  tab: AgentRailTab
  onTabChange: (tab: AgentRailTab) => void
  projectId: string
  projectPath: string
  /** 当前会话的全部轮次（页面按 threadKey 匹配后的 activeTurns）；无会话传空数组。 */
  turns: LocalAgentRunDetail[]
  selectedThreadId: string | null
  modelId: string
  dispatchBlockedHint: string | null
  onOpenThread: (threadId: string, targetProjectId?: string) => void
  onOpenPage: (requirementId?: string) => void
  /** 输入框附件点击：切到工作区文件 tab 后把文件/文件夹聚焦到指定位置。 */
  filesFocusRequest?: AgentWorkspaceFilesFocusRequest | null
  onFilesFocusConsumed?: (token: number) => void
}

/** Agent 右栏功能区：审阅（改动） / 产出（新建文件） / 工作区文件 / 需求，各 tab 隔离。 */
export function AgentRightRail({ tab, onTabChange, projectId, projectPath, turns, selectedThreadId, modelId, dispatchBlockedHint, onOpenThread, onOpenPage, filesFocusRequest = null, onFilesFocusConsumed }: AgentRightRailProps) {
  const { t } = useI18n()
  const summaries = useAppStore((state) => state.requirementSummariesByProjectId[projectId] ?? EMPTY_SUMMARIES)
  const openCount = useMemo(() => summaries.filter((item) => isOpenRequirementStatus(item.status)).length, [summaries])
  const sessionChanges = useMemo(() => aggregateSessionChanges(projectId, turns), [projectId, turns])
  const changeCount = sessionChanges.length
  const outputCount = useMemo(() => sessionChanges.filter((change) => change.kind === 'create' && !change.undone).length, [sessionChanges])

  const tabs: Array<{ value: AgentRailTab; label: string; icon: ReactNode; count?: number }> = [
    { value: 'changes', label: t('localAgent.rail.tabReview'), icon: <FilePenLine className="h-3.5 w-3.5" strokeWidth={1.8} />, count: changeCount },
    { value: 'outputs', label: t('localAgent.rail.tabOutputs'), icon: <FilePlus2 className="h-3.5 w-3.5" strokeWidth={1.8} />, count: outputCount },
    { value: 'files', label: t('localAgent.rail.tabFiles'), icon: <FolderTree className="h-3.5 w-3.5" strokeWidth={1.8} /> },
    { value: 'requirements', label: t('localAgent.rail.tabRequirements'), icon: <ListChecks className="h-3.5 w-3.5" strokeWidth={1.8} />, count: openCount },
  ]

  return (
    <section className="flex h-full min-h-0 w-full flex-col">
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
                {typeof item.count === 'number' && item.count > 0 ? <span className={`shrink-0 tabular-nums ${active ? 'text-white/75' : 'opacity-60'}`}>{item.count}</span> : null}
              </button>
            )
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {tab === 'changes' ? <AgentChangesRail key={`${projectId}:${selectedThreadId ?? 'none'}`} projectId={projectId} projectPath={projectPath} turns={turns} selectedThreadId={selectedThreadId} /> : null}
        {tab === 'outputs' ? <AgentOutputsRail key={`${projectId}:${selectedThreadId ?? 'none'}`} projectId={projectId} projectPath={projectPath} turns={turns} selectedThreadId={selectedThreadId} /> : null}
        {tab === 'files' ? <AgentWorkspaceFilesRail key={projectId} projectId={projectId} projectPath={projectPath} focusRequest={filesFocusRequest} onFocusConsumed={onFilesFocusConsumed} /> : null}
        {tab === 'requirements' ? <AgentRequirementRail projectId={projectId} projectPath={projectPath} selectedThreadId={selectedThreadId} modelId={modelId} dispatchBlockedHint={dispatchBlockedHint} onOpenThread={onOpenThread} onOpenPage={onOpenPage} /> : null}
      </div>
    </section>
  )
}

type CollapsedRailItemsInput = {
  tab: AgentRailTab
  requirementItems: RequirementSummary[]
  turns: LocalAgentRunDetail[]
  projectId: string
  onExpand: () => void
}

/**
 * 折叠轨条目：跟随当前 tab。必须返回元素数组而不是组件节点——
 * 空列表要让 CollapsedSidebarRail 真的数到 0，只留展开按钮卡。
 */
export function renderAgentRightRailCollapsedItems({ tab, requirementItems, turns, projectId, onExpand }: CollapsedRailItemsInput): ReactNode[] {
  if (tab === 'requirements') return renderAgentRequirementRailItems(requirementItems, onExpand)
  if (tab === 'files') return []
  if (tab === 'outputs') {
    return aggregateSessionChanges(projectId, turns)
      .filter((change) => change.kind === 'create' && !change.undone)
      .slice(0, 8)
      .map((change) => (
        <SidebarRailItem key={change.path} label={change.path} tooltipSide="left" onClick={onExpand}>
          <FilePlus2 className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
        </SidebarRailItem>
      ))
  }
  return aggregateSessionChanges(projectId, turns)
    .slice(0, 8)
    .map((change) => {
      const Icon = change.kind === 'create' ? FilePlus2 : FilePenLine
      return (
        <SidebarRailItem key={change.path} label={change.path} tooltipSide="left" onClick={onExpand}>
          <Icon className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
        </SidebarRailItem>
      )
    })
}
