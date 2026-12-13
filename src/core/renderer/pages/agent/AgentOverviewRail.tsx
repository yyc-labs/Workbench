import { ArrowDownWideNarrow, ArrowUpNarrowWide, ChevronRight, ExternalLink, FilePenLine, FilePlus2, ListChecks, RefreshCw } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'
import type { RequirementSummary } from '../../../shared/types/requirement'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { useAppStore } from '../../stores/appStore'
import { isOpenRequirementStatus } from '../requirements/requirementPage.utils'
import { AgentChangesList, AgentReviewDetail } from './AgentChangesRail'
import { AgentOutputDetail, AgentOutputsList } from './AgentOutputsRail'
import { AgentRequirementSection } from './AgentRequirementRail'
import { type AggregatedSessionChange, aggregateSessionChanges } from './agentRail.changes'
import { collectSessionImageOutputs } from './agentRail.images'

const EMPTY_SUMMARIES: RequirementSummary[] = []
const SECTION_OPEN_STORAGE_KEY = 'app:agent-rail-sections-open'
const OUTPUT_ORDER_STORAGE_KEY = 'app:agent-rail-outputs-order'

type OutputOrder = 'desc' | 'asc'

/** 截图产出排序偏好：默认最新在前，用户可切最早在前；存本地。 */
function readOutputOrder(): OutputOrder {
  try {
    return window.localStorage.getItem(OUTPUT_ORDER_STORAGE_KEY) === 'asc' ? 'asc' : 'desc'
  } catch {
    return 'desc'
  }
}

function storeOutputOrder(order: OutputOrder): void {
  try {
    window.localStorage.setItem(OUTPUT_ORDER_STORAGE_KEY, order)
  } catch {
    // localStorage 不可写时仅本次会话生效。
  }
}

type SectionKey = 'requirements' | 'outputs' | 'review'

const SECTION_KEYS: readonly SectionKey[] = ['requirements', 'outputs', 'review']

const DEFAULT_SECTION_OPEN: Record<SectionKey, boolean> = { requirements: true, outputs: true, review: true }

/** 独立折叠、默认全展开；只记录用户手动收起/展开的结果。 */
function readSectionOpen(): Record<SectionKey, boolean> {
  try {
    const raw = window.localStorage.getItem(SECTION_OPEN_STORAGE_KEY)
    if (!raw) return DEFAULT_SECTION_OPEN
    const parsed = JSON.parse(raw) as Partial<Record<SectionKey, unknown>>
    return {
      requirements: parsed.requirements !== false,
      outputs: parsed.outputs !== false,
      review: parsed.review !== false,
    }
  } catch {
    return DEFAULT_SECTION_OPEN
  }
}

function storeSectionOpen(state: Record<SectionKey, boolean>): void {
  try {
    window.localStorage.setItem(SECTION_OPEN_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // 隐私模式等场景下 localStorage 不可写，忽略即可
  }
}

type OverviewDetail = { kind: 'review' | 'output'; change: AggregatedSessionChange }

type AgentOverviewRailProps = {
  projectId: string
  projectPath: string
  /** 当前会话的全部轮次；无会话传空数组。 */
  turns: LocalAgentRunDetail[]
  selectedThreadId: string | null
  modelId: string
  dispatchBlockedHint: string | null
  onOpenThread: (threadId: string, targetProjectId?: string) => void
  onOpenPage: (requirementId?: string) => void
}

/**
 * 右栏「概览」：需求 / 产出 / 审阅三段堆叠。
 * 每段独立折叠（记忆）、内容限高约栏高 1/3 并内部滚动；点条目仍整栏钻取详情。
 */
export function AgentOverviewRail({ projectId, projectPath, turns, selectedThreadId, modelId, dispatchBlockedHint, onOpenThread, onOpenPage }: AgentOverviewRailProps) {
  const { t } = useI18n()
  const loadThread = useAppStore((state) => state.loadLocalAgentThread)
  const summaries = useAppStore((state) => state.requirementSummariesByProjectId[projectId] ?? EMPTY_SUMMARIES)
  const requirementListStatus = useAppStore((state) => state.requirementListStatusByProjectId[projectId] ?? 'idle')
  const loadProjectRequirements = useAppStore((state) => state.loadProjectRequirements)

  const changes = useMemo(() => aggregateSessionChanges(projectId, turns), [projectId, turns])
  // 新建且未撤销的文件进「产出」；审阅只显示其余改动，同一文件不在两处重复出现。
  const outputs = useMemo(() => changes.filter((change) => change.kind === 'create' && !change.undone), [changes])
  const reviewChanges = useMemo(() => changes.filter((change) => !(change.kind === 'create' && !change.undone)), [changes])
  const imageOutputs = useMemo(() => collectSessionImageOutputs(turns), [turns])
  const openCount = useMemo(() => summaries.filter((item) => isOpenRequirementStatus(item.status)).length, [summaries])

  const [openSections, setOpenSections] = useState(readSectionOpen)
  const [outputOrder, setOutputOrder] = useState<OutputOrder>(readOutputOrder)
  const [detail, setDetail] = useState<OverviewDetail | null>(null)

  const toggleOutputOrder = useCallback(() => {
    setOutputOrder((previous) => {
      const next: OutputOrder = previous === 'desc' ? 'asc' : 'desc'
      storeOutputOrder(next)
      return next
    })
  }, [])

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((previous) => {
      const next = { ...previous, [key]: !previous[key] }
      storeSectionOpen(next)
      return next
    })
  }, [])

  // 运行中 store 只 patch changeCount，改动明细要重拉线程才会出现新文件。
  const latestTurn = turns[turns.length - 1] ?? null
  const changeCountSignal = latestTurn?.summary.changeCount ?? 0
  const prevSignalRef = useRef<number | null>(null)
  useEffect(() => {
    const prev = prevSignalRef.current
    prevSignalRef.current = changeCountSignal
    if (prev === null || prev === changeCountSignal || !selectedThreadId) return
    void loadThread(projectId, selectedThreadId)
  }, [changeCountSignal, loadThread, projectId, selectedThreadId])

  // 分区高度分配：短区按自然高度，长区（有滚动条）吃掉剩余空间；都放不下时平分区平均。
  const listRef = useRef<HTMLDivElement | null>(null)
  const [sectionHeights, setSectionHeights] = useState<Partial<Record<SectionKey, number>>>({})
  useLayoutEffect(() => {
    if (detail) return
    const container = listRef.current
    if (!container) return

    const compute = () => {
      const root = listRef.current
      if (!root || root.clientHeight <= 0) return
      const headers = Array.from(root.querySelectorAll<HTMLElement>('[data-overview-section-header]'))
      const reservedHeaders = headers.reduce((sum, element) => sum + element.getBoundingClientRect().height, 0)
      // 分区之间只有 n-1 条分隔线；多留 1px 抵消亚像素取整，避免“刚好装下”却出滚动条。
      const available = Math.max(0, root.clientHeight - reservedHeaders - Math.max(0, headers.length - 1) - 1)
      if (available <= 0) return

      const bodies = new Map<SectionKey, HTMLElement>()
      for (const element of root.querySelectorAll<HTMLElement>('[data-overview-section-body]')) {
        const key = element.dataset.overviewSectionBody as SectionKey | undefined
        if (key) bodies.set(key, element)
      }

      const openKeys = SECTION_KEYS.filter((key) => openSections[key] && bodies.has(key))
      const natural = new Map<SectionKey, number>()
      for (const key of openKeys) natural.set(key, bodies.get(key)?.offsetHeight ?? 0)

      const allocation = new Map<SectionKey, number>()
      let remaining = available
      let flexible = [...openKeys]
      while (flexible.length > 0) {
        const share = remaining / flexible.length
        const fitting = flexible.filter((key) => (natural.get(key) ?? 0) <= share)
        if (fitting.length === 0) {
          for (const key of flexible) allocation.set(key, Math.max(0, Math.floor(share)))
          break
        }
        for (const key of fitting) {
          const value = natural.get(key) ?? 0
          allocation.set(key, value)
          remaining -= value
        }
        const fittingSet = new Set(fitting)
        flexible = flexible.filter((key) => !fittingSet.has(key))
      }

      // 内容装得下时把剩余空间均分给展开的分区：整栏刚好占满，不出现外层滚动条，也不会裁掉内容。
      const leftover = available - [...allocation.values()].reduce((sum, value) => sum + value, 0)
      if (leftover > 0 && allocation.size > 0) {
        const share = leftover / allocation.size
        for (const key of allocation.keys()) allocation.set(key, (allocation.get(key) ?? 0) + share)
      }

      const next: Partial<Record<SectionKey, number>> = {}
      for (const [key, value] of allocation) next[key] = value
      setSectionHeights((previous) => {
        if (previous.requirements === next.requirements && previous.outputs === next.outputs && previous.review === next.review) return previous
        return next
      })
    }

    compute()
    const containerObserver = new ResizeObserver(compute)
    containerObserver.observe(container)
    const bodyObservers: ResizeObserver[] = []
    for (const element of container.querySelectorAll<HTMLElement>('[data-overview-section-body]')) {
      const observer = new ResizeObserver(compute)
      observer.observe(element)
      bodyObservers.push(observer)
    }
    return () => {
      containerObserver.disconnect()
      for (const observer of bodyObservers) observer.disconnect()
    }
  }, [detail, openSections])

  const openOriginal = (change: AggregatedSessionChange) => setDetail({ kind: 'output', change })

  if (detail) {
    return detail.kind === 'review' ? (
      <AgentReviewDetail projectId={projectId} projectPath={projectPath} changes={reviewChanges} selected={detail.change} onSelect={(change) => setDetail({ kind: 'review', change })} onOpenOriginal={openOriginal} onBack={() => setDetail(null)} />
    ) : (
      <AgentOutputDetail projectId={projectId} projectPath={projectPath} selected={detail.change} onBack={() => setDetail(null)} />
    )
  }

  return (
    <div ref={listRef} className="flex h-full min-h-0 flex-col overflow-y-auto">
      <OverviewSection
        sectionKey="requirements"
        open={openSections.requirements}
        onToggle={() => toggleSection('requirements')}
        icon={<ListChecks className="h-4 w-4 shrink-0 text-[color:var(--color-ref-violet)]" strokeWidth={1.7} />}
        title={t('localAgent.rail.tabRequirements')}
        count={openCount}
        actions={
          <>
            <Tooltip content={t('requirement.action.refresh')} delayMs={80}>
              <button
                type="button"
                aria-label={t('requirement.action.refresh')}
                aria-busy={requirementListStatus === 'loading'}
                onClick={() => void loadProjectRequirements(projectId)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${requirementListStatus === 'loading' ? 'animate-spin' : ''}`} />
              </button>
            </Tooltip>
            <Tooltip content={t('localAgent.requirements.openPage')} delayMs={80}>
              <button
                type="button"
                aria-label={t('localAgent.requirements.openPage')}
                onClick={() => onOpenPage()}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            </Tooltip>
          </>
        }
        maxHeight={sectionHeights.requirements}
      >
        <AgentRequirementSection projectId={projectId} projectPath={projectPath} selectedThreadId={selectedThreadId} modelId={modelId} dispatchBlockedHint={dispatchBlockedHint} onOpenThread={onOpenThread} onOpenPage={onOpenPage} />
      </OverviewSection>

      <OverviewSection
        sectionKey="outputs"
        open={openSections.outputs}
        onToggle={() => toggleSection('outputs')}
        icon={<FilePlus2 className="h-4 w-4 shrink-0 text-[color:var(--color-success)]" strokeWidth={1.7} />}
        title={t('localAgent.rail.tabOutputs')}
        count={outputs.length + imageOutputs.length}
        actions={
          <Tooltip content={t(outputOrder === 'desc' ? 'localAgent.rail.outputsOrderDesc' : 'localAgent.rail.outputsOrderAsc')} delayMs={80}>
            <button
              type="button"
              aria-label={t(outputOrder === 'desc' ? 'localAgent.rail.outputsOrderDesc' : 'localAgent.rail.outputsOrderAsc')}
              onClick={toggleOutputOrder}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              {outputOrder === 'desc' ? <ArrowDownWideNarrow className="h-3.5 w-3.5" /> : <ArrowUpNarrowWide className="h-3.5 w-3.5" />}
            </button>
          </Tooltip>
        }
        maxHeight={sectionHeights.outputs}
      >
        <AgentOutputsList projectId={projectId} turns={turns} selectedThreadId={selectedThreadId} imageOrder={outputOrder} onSelect={(change) => setDetail({ kind: 'output', change })} />
      </OverviewSection>

      <OverviewSection sectionKey="review" open={openSections.review} onToggle={() => toggleSection('review')} icon={<FilePenLine className="h-4 w-4 shrink-0 text-[color:var(--color-warning)]" strokeWidth={1.7} />} title={t('localAgent.rail.tabReview')} count={reviewChanges.length} maxHeight={sectionHeights.review}>
        <AgentChangesList changes={reviewChanges} turns={turns} selectedThreadId={selectedThreadId} onSelect={(change) => setDetail({ kind: 'review', change })} onOpenOriginal={openOriginal} />
      </OverviewSection>
    </div>
  )
}

type OverviewSectionProps = {
  sectionKey: SectionKey
  open: boolean
  onToggle: () => void
  icon: ReactNode
  title: string
  count: number
  actions?: ReactNode
  maxHeight?: number
  children: ReactNode
}

function OverviewSection({ sectionKey, open, onToggle, icon, title, count, actions, maxHeight, children }: OverviewSectionProps) {
  return (
    <section data-overview-section={sectionKey} className="shrink-0 border-b border-[color:var(--color-border)]/60 last:border-b-0">
      <div data-overview-section-header className="flex items-center gap-1.5 px-3 pb-1.5 pt-2.5">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] transition-transform ${open ? 'rotate-90' : ''}`} />
          {icon}
          <span className="min-w-0 truncate text-xs font-semibold text-[color:var(--color-foreground)]">{title}</span>
          <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{count}</span>
        </button>
        {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
      </div>
      {open ? (
        <div className="overflow-y-auto" style={maxHeight === undefined ? undefined : { maxHeight }}>
          <div data-overview-section-body={sectionKey}>{children}</div>
        </div>
      ) : null}
    </section>
  )
}
