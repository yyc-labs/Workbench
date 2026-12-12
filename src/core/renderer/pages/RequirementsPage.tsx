import { FileText, FolderTree, ListChecks, Plus, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { shallow } from 'zustand/shallow'
import { defaultAiRuntimeProfiles, resolveProjectAiRuntimeProfileId } from '../../shared/aiRuntimeProfiles'
import { REQUIREMENT_LOCAL_AGENT_ID } from '../../shared/requirement/requirement.rules'
import { heuristicsRequirementMeta } from '../../shared/requirement/requirementMeta'
import { resolveRequirementCliTarget, resolveRequirementManualTarget, resolveRequirementModelTarget } from '../../shared/requirement/requirementSources'
import type { Requirement, RequirementDispatchResult, RequirementGeneratedMeta, RequirementGenerationSource, RequirementPriority, RequirementScheduleMode, RequirementStatus } from '../../shared/types/requirement'
import { ModalShell } from '../components/ModalShell'
import { ProjectRouteHeader } from '../components/ProjectRouteHeader'
import { CollapsedSidebarCard } from '../components/project-sidebar/CollapsedSidebarCard'
import { CollapsedSidebarRail, SidebarRailItem } from '../components/project-sidebar/CollapsedSidebarRail'
import { SidebarEdgeDivider } from '../components/project-sidebar/SidebarEdgeDivider'
import { SidebarRailButton } from '../components/project-sidebar/SidebarRailButton'
import { PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS, useProjectSidebar } from '../components/project-sidebar/useProjectSidebar'
import { useBackToPreviousRoute } from '../hooks/useBackToPreviousRoute'
import { useComponentGapFlush } from '../hooks/useComponentGapFlush'
import { useI18n } from '../i18n'
import { projectDisplayName } from '../lib/projectDisplay'
import { preloadProjectPane } from '../lib/projectPagePreload'
import { joinProjectPath } from '../lib/projectPaths'
import { useAppStore } from '../stores/appStore'
import { resolveTreeNodeFolderPath } from './code/code.pathActions'
import type { RequirementGenerationDraft } from './requirements/RequirementAiDraftPane'
import { RequirementAiDraftPane } from './requirements/RequirementAiDraftPane'
import { RequirementComposer } from './requirements/RequirementComposer'
import { RequirementComposerGuides } from './requirements/RequirementComposerGuides'
import { RequirementDetailView } from './requirements/RequirementDetailView'
import { RequirementDispatchDialog } from './requirements/RequirementDispatchDialog'
import type { RequirementDraft } from './requirements/RequirementEditorDialog'
import { RequirementEditorDialog } from './requirements/RequirementEditorDialog'
import { RequirementFilePreview } from './requirements/RequirementFilePreview'
import { RequirementFileTreePane } from './requirements/RequirementFileTreePane'
import { RequirementFilterMenu } from './requirements/RequirementFilterMenu'
import type { RequirementGroup } from './requirements/RequirementList'
import { RequirementList } from './requirements/RequirementList'
import { RequirementViewerTabs } from './requirements/RequirementViewerTabs'
import type { RequirementPathReference } from './requirements/requirement.imagePaste'
import type { RequirementComposeDraft, RequirementComposerQueueItem, RequirementViewTarget } from './requirements/requirementPage.draft'
import { clearComposerDraft, clearViewHistory, pushViewHistory, readActiveView, readComposerQueue, readViewHistory, removeViewHistoryItem, writeActiveView, writeComposerQueue } from './requirements/requirementPage.draft'
import type { RequirementStatusFilter } from './requirements/requirementPage.utils'
import { isOpenRequirementStatus, requirementBucketOf, requirementDayBucketOrder, requirementStatusDotClass } from './requirements/requirementPage.utils'
import { useRequirementFileTree } from './requirements/useRequirementFileTree'

const REQUIREMENTS_SPLIT_QUERY = '(max-width: 1079px)'
const AI_DRAFT_TARGET_ID = 'latest'

function fileBaseName(relativePath: string) {
  return relativePath.split(/[\\/]/).pop() ?? relativePath
}

export function RequirementsPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const { t, formatDateTime } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const goBack = useBackToPreviousRoute(projectId ? `/project/${projectId}/code` : '/')

  // aiRuntimeProfileId / cli 是项目自己的 AI 启动配置：生成通道直接复用它，换档也写回这里。
  const project = useAppStore((s) => {
    const found = s.projects.find((item) => item.id === projectId)
    if (!found) return undefined
    return { id: found.id, name: found.name, customName: found.customName, path: found.path, aiRuntimeProfileId: found.aiRuntimeProfileId, cli: found.cli }
  }, shallow)
  const projects = useAppStore((s) => s.projects.map((item) => ({ id: item.id, name: projectDisplayName(item) })))
  const aiRuntimeProfiles = useAppStore((s) => s.config.aiRuntimeProfiles ?? [])
  const activeAiRuntimeProfileId = useAppStore((s) => s.config.activeAiRuntimeProfileId ?? '')
  const setProjectAiRuntimeProfile = useAppStore((s) => s.setProjectAiRuntimeProfile)
  const aiCommit = useAppStore((s) => s.config.aiCommit)
  const summaries = useAppStore((s) => (projectId ? (s.requirementSummariesByProjectId[projectId] ?? []) : []))
  const listStatus = useAppStore((s) => (projectId ? (s.requirementListStatusByProjectId[projectId] ?? 'idle') : 'idle'))
  const activeId = useAppStore((s) => (projectId ? s.activeRequirementIdByProjectId[projectId] : undefined))
  const busyId = useAppStore((s) => s.requirementBusyId)
  const errorText = useAppStore((s) => s.requirementError)
  const loadProjectRequirements = useAppStore((s) => s.loadProjectRequirements)
  const openRequirement = useAppStore((s) => s.openRequirement)
  const createRequirement = useAppStore((s) => s.createRequirement)
  const updateRequirement = useAppStore((s) => s.updateRequirement)
  const removeRequirement = useAppStore((s) => s.removeRequirement)
  const setRequirementStatus = useAppStore((s) => s.setRequirementStatus)
  const scheduleRequirement = useAppStore((s) => s.scheduleRequirement)
  const dispatchRequirement = useAppStore((s) => s.dispatchRequirement)
  const setRequirementDispatchDefaultAgent = useAppStore((s) => s.setRequirementDispatchDefaultAgent)
  const configuredDispatchAgent = useAppStore((s) => s.config.requirementDispatch?.defaultAgent ?? '')
  // 生成元信息走 CLI 拉起，不能把「内置 Agent」这个保留 id 当成命令执行。
  const generationFallbackAgent = configuredDispatchAgent && configuredDispatchAgent !== REQUIREMENT_LOCAL_AGENT_ID ? configuredDispatchAgent : undefined
  const configuredComposerSource = useAppStore((s) => s.config.requirementDispatch?.composerSource ?? 'model')
  const setRequirementComposerSource = useAppStore((s) => s.setRequirementComposerSource)
  const generateRequirementMeta = useAppStore((s) => s.generateRequirementMeta)
  const localAgentConfig = useAppStore((s) => s.localAgentConfig)
  const loadLocalAgentConfig = useAppStore((s) => s.loadLocalAgentConfig)

  const [filter, setFilter] = useState<RequirementStatusFilter>('open')
  const [activeTag, setActiveTag] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Requirement | null>(null)
  const [dispatch, setDispatch] = useState<{ open: boolean; requirement: Requirement | null; prompt: string; loading: boolean; result: RequirementDispatchResult | null }>({
    open: false,
    requirement: null,
    prompt: '',
    loading: false,
    result: null,
  })

  // 派发弹窗的 provider 可用性：打开时按项目落点环境（native / WSL）探测一次。
  const [providerAvailability, setProviderAvailability] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (!dispatch.open || !projectId) return
    let cancelled = false
    void window.electronAPI
      .detectRequirementProviders(projectId)
      .then((items) => {
        if (!cancelled) setProviderAvailability(Object.fromEntries(items.map((item) => [item.id, item.available])))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [dispatch.open, projectId])

  // 中栏对话框：正文由用户写，标题等元信息走 AI 生成；失败时草稿连同 AI 原文留在选择区里兜底。
  const [composerSource, setComposerSource] = useState<RequirementGenerationSource>(configuredComposerSource)
  const [generating, setGenerating] = useState(false)
  const [generation, setGeneration] = useState<{ draft: RequirementComposeDraft; description: string; error: string | null; fallback: RequirementGeneratedMeta | null; raw: string | null } | null>(null)

  // 编辑回填：需求正文填进输入框（不再开弹窗），被挤下去的内容进上方暂存队列（落盘 localStorage）。
  const [composerEditing, setComposerEditing] = useState<{ requirementId: string; originalText: string } | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [composerQueue, setComposerQueue] = useState<RequirementComposerQueueItem[]>([])
  const [restoreRequest, setRestoreRequest] = useState<{ text: string; token: number } | null>(null)
  const composerTextRef = useRef('')
  const restoreTokenRef = useRef(0)
  const inflightGenerateRef = useRef<{ requestId: string; draft: RequirementComposeDraft } | null>(null)

  // 中间查看区：一次只看一个视图（需求正文或工作区文件），并留下可切换的历史标签。
  const [viewTarget, setViewTarget] = useState<RequirementViewTarget | null>(null)
  const [viewHistory, setViewHistory] = useState<RequirementViewTarget[]>([])
  const hydratedProjectRef = useRef<string | null>(null)

  useEffect(() => {
    setComposerSource(configuredComposerSource)
  }, [configuredComposerSource])

  // 本机 Agent 通道用哪一档，跟的是项目的 AI 启动配置（没单独设过就落到全局默认/内置档）；选档也写回这一处。
  const composerAgentProfiles = useMemo(() => (aiRuntimeProfiles.length > 0 ? aiRuntimeProfiles : defaultAiRuntimeProfiles()), [aiRuntimeProfiles])
  const composerAgentProfileId = useMemo(() => (project ? resolveProjectAiRuntimeProfileId(project, activeAiRuntimeProfileId) : ''), [activeAiRuntimeProfileId, project])
  const handleComposerAgentProfileChange = useCallback(
    (profileId: string) => {
      if (projectId) void setProjectAiRuntimeProfile(projectId, profileId)
    },
    [projectId, setProjectAiRuntimeProfile],
  )

  const layoutGridRef = useRef<HTMLDivElement | null>(null)
  const [isNarrowViewport, setIsNarrowViewport] = useState(() => window.matchMedia(REQUIREMENTS_SPLIT_QUERY).matches)
  const { collapsed: isTreeCollapsed, setCollapsed: setIsTreeCollapsed, width: treeWidth, isResizing: isTreeResizing, railWidth, startResize: startTreeResize } = useProjectSidebar({ pane: 'requirements', defaultWidth: 260, minWidth: 200, maxWidth: 460, minRestWidth: 760 })
  const { collapsed: isListCollapsed, setCollapsed: setIsListCollapsed, width: listWidth, isResizing: isListResizing, startResize: startListResize } = useProjectSidebar({ pane: 'requirements-list', side: 'right', defaultWidth: 360, minWidth: 300, maxWidth: 460, minRestWidth: 760 })
  const isFlushLayout = useComponentGapFlush()
  // 折叠轨卡片锚点：左栏（文件树）与右栏（需求列表）各自记住触发的轨道按钮。
  const [treeCardAnchor, setTreeCardAnchor] = useState<HTMLElement | null>(null)
  const [listCardAnchor, setListCardAnchor] = useState<HTMLElement | null>(null)
  const toggleTreeCard = (event: React.MouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setTreeCardAnchor((current) => (current === anchor ? null : anchor))
  }
  const toggleListCard = (event: React.MouseEvent<HTMLButtonElement>) => {
    const anchor = event.currentTarget
    setListCardAnchor((current) => (current === anchor ? null : anchor))
  }

  const projectPath = project?.path ?? ''
  const tree = useRequirementFileTree({ projectPath })
  // 引用胶囊点击 → 左栏定位请求（token 递增触发 CodeFileTree 的滚动 + 闪烁高亮）。
  const [treeLocateRequest, setTreeLocateRequest] = useState<{ relativePath: string; token: number } | null>(null)

  useEffect(() => {
    const media = window.matchMedia(REQUIREMENTS_SPLIT_QUERY)
    const syncViewport = () => setIsNarrowViewport(media.matches)
    syncViewport()
    media.addEventListener('change', syncViewport)
    return () => media.removeEventListener('change', syncViewport)
  }, [])

  useEffect(() => {
    if (!projectId) return
    void loadProjectRequirements(projectId)
  }, [loadProjectRequirements, projectId])

  // 派发弹窗要判断「内置 Agent」是否可用，进页补一次本地 Agent 配置。
  useEffect(() => {
    void loadLocalAgentConfig()
  }, [loadLocalAgentConfig])

  // 队列与编辑态按项目走：切项目重载暂存队列，编辑态不跨项目残留。
  useEffect(() => {
    setComposerEditing(null)
    setEditingTitle('')
    setRestoreRequest(null)
    setComposerQueue(projectId ? readComposerQueue(projectId) : [])
  }, [projectId])

  useEffect(() => {
    if (!projectId) return
    return window.electronAPI.onRequirementFilesChanged((payload) => {
      if (payload.projectId !== projectId) return
      void loadProjectRequirements(projectId)
    })
  }, [loadProjectRequirements, projectId])

  const tags = useMemo(() => [...new Set(summaries.flatMap((item) => item.tags))].sort(), [summaries])

  const visible = useMemo(() => {
    return summaries.filter((item) => {
      if (filter === 'open' && !isOpenRequirementStatus(item.status)) return false
      if (filter !== 'open' && filter !== 'all' && item.status !== filter) return false
      if (activeTag && !item.tags.includes(activeTag)) return false
      return true
    })
  }, [activeTag, filter, summaries])

  const groups = useMemo<RequirementGroup[]>(() => {
    const now = new Date()
    const byBucket = new Map<RequirementGroup['bucket'], RequirementGroup['items']>()
    for (const item of visible) {
      const bucket = requirementBucketOf(item.scheduledAt, now)
      const list = byBucket.get(bucket)
      if (list) list.push(item)
      else byBucket.set(bucket, [item])
    }
    return [...byBucket.entries()]
      .sort((a, b) => requirementDayBucketOrder(a[0]) - requirementDayBucketOrder(b[0]))
      .map(([bucket, items]) => ({
        bucket,
        items: [...items].sort((x, y) => (y.scheduledAt ?? 0) - (x.scheduledAt ?? 0) || y.updatedAt - x.updatedAt),
      }))
  }, [visible])

  const viewRequirementId = viewTarget?.kind === 'requirement' ? viewTarget.id : null
  const viewedRequirement = useAppStore((s) => (projectId && viewRequirementId ? s.requirementDetails[`${projectId}:${viewRequirementId}`] : undefined))

  /** 打开一条需求：右栏高亮 + 中间查看区切换，并写进历史标签。 */
  const focusRequirement = useCallback(
    (id: string, label?: string) => {
      if (!projectId) return
      const title = label ?? summaries.find((item) => item.id === id)?.title ?? id
      const target: RequirementViewTarget = { id, kind: 'requirement', label: title }
      setViewTarget(target)
      setViewHistory(pushViewHistory(projectId, target))
      writeActiveView(projectId, target)
      void openRequirement(projectId, id)
    },
    [openRequirement, projectId, summaries],
  )

  const handleSelectRequirement = useCallback((id: string) => focusRequirement(id), [focusRequirement])

  // 进页面先接上上次看的内容；没有历史就打开第一条需求，避免中间栏一片空白。
  useEffect(() => {
    if (!projectId || hydratedProjectRef.current === projectId) return
    const stored = readViewHistory(projectId)
    if (stored.length > 0) {
      hydratedProjectRef.current = projectId
      setViewHistory(stored)
      // 标签顺序恒定，最近看的以单记的激活项为准；老数据没记过就落到最后追加的一条。
      const active = readActiveView(projectId)
      const latest = ((active && stored.find((item) => item.kind === active.kind && item.id === active.id)) || stored[stored.length - 1]) ?? null
      setViewTarget(latest)
      if (latest?.kind === 'requirement') void openRequirement(projectId, latest.id)
      return
    }
    const first = visible[0]
    if (!first) return
    hydratedProjectRef.current = projectId
    focusRequirement(first.id, first.title)
  }, [focusRequirement, openRequirement, projectId, visible])

  // 从 Agent 页需求卡片「在需求页打开」带过来的定位请求；消费一次后清掉路由状态。
  // 项目内跳转走路由 state；全局 Agent 页交还主窗口时只能带 query，两条都认。
  const focusRequirementId = (location.state as { focusRequirementId?: string } | null)?.focusRequirementId ?? new URLSearchParams(location.search).get('requirement')
  useEffect(() => {
    if (!projectId || !focusRequirementId) return
    if (!summaries.some((item) => item.id === focusRequirementId)) return
    hydratedProjectRef.current = projectId
    focusRequirement(focusRequirementId)
    navigate(location.pathname, { replace: true, state: null })
  }, [focusRequirementId, focusRequirement, navigate, projectId, summaries, location.pathname])

  const handlePreviewFile = useCallback(
    (relativePath: string) => {
      if (!projectId || !relativePath) return
      const target: RequirementViewTarget = { id: relativePath, kind: 'file', label: fileBaseName(relativePath) }
      setViewTarget(target)
      setViewHistory(pushViewHistory(projectId, target))
      writeActiveView(projectId, target)
    },
    [projectId],
  )

  const { revealRelativePath, setSelectedPaths: setTreeSelectedPaths } = tree
  /** 点击输入框里的引用胶囊：折叠时先展开左栏，展开祖先链并滚动定位、高亮该行；文件同时在中间查看区打开。 */
  const handleActivateReference = useCallback(
    async (reference: RequirementPathReference) => {
      if (!projectPath || !reference.relativePath) return
      setIsTreeCollapsed(false)
      if (reference.kind === 'file') handlePreviewFile(reference.relativePath)
      await revealRelativePath(reference.relativePath, reference.kind)
      setTreeSelectedPaths([reference.relativePath])
      setTreeLocateRequest((prev) => ({ relativePath: reference.relativePath, token: (prev?.token ?? 0) + 1 }))
    },
    [handlePreviewFile, projectPath, revealRelativePath, setIsTreeCollapsed, setTreeSelectedPaths],
  )

  const handleSelectTarget = useCallback(
    (target: RequirementViewTarget) => {
      if (target.kind === 'requirement') {
        focusRequirement(target.id, target.label)
        return
      }
      if (!projectId) return
      setViewTarget(target)
      setViewHistory(pushViewHistory(projectId, target))
      writeActiveView(projectId, target)
    },
    [focusRequirement, projectId],
  )

  const handleCloseTarget = useCallback(
    (target: RequirementViewTarget) => {
      if (!projectId) return
      const next = removeViewHistoryItem(projectId, target)
      setViewHistory(next)
      if (target.kind === 'aiDraft') setGeneration(null)
      const isCurrent = viewTarget?.kind === target.kind && viewTarget?.id === target.id
      if (!isCurrent) return
      const nextRequirement = next.find((item) => item.kind === 'requirement')
      setViewTarget(next[0] ?? null)
      writeActiveView(projectId, next[0] ?? null)
      if (nextRequirement?.kind === 'requirement') void openRequirement(projectId, nextRequirement.id)
    },
    [openRequirement, projectId, viewTarget],
  )

  /** 关闭所有标签：历史整条清空并落盘删除，回落逻辑已在 hydration 里被 hydratedProjectRef 挡住，不会复活。 */
  const handleViewerCloseAll = useCallback(() => {
    if (!projectId) return
    clearViewHistory(projectId)
    setViewHistory([])
    setGeneration(null)
    setViewTarget(null)
  }, [projectId])

  const revealFolder = useCallback(
    (relativePath: string, nodeKind: 'file' | 'directory' = 'file') => {
      if (!projectPath) return
      void window.electronAPI.openFolder(resolveTreeNodeFolderPath(projectPath, relativePath, nodeKind), nodeKind === 'file' ? joinProjectPath(projectPath, relativePath) : undefined)
    },
    [projectPath],
  )

  const fillComposer = useCallback((text: string) => {
    restoreTokenRef.current += 1
    setRestoreRequest({ text, token: restoreTokenRef.current })
  }, [])

  const pushComposerQueue = useCallback(
    (entry: { text: string; requirementId: string | null }) => {
      if (!projectId || !entry.text.trim()) return
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      setComposerQueue((prev) => writeComposerQueue(projectId, [...prev, { id, text: entry.text, requirementId: entry.requirementId }]))
    },
    [projectId],
  )

  /** 输入框当前有内容就先塞进队列（带着编辑关联），别让编辑回填或取回把内容顶丢。 */
  const stashComposerIfNeeded = useCallback(() => {
    const text = composerTextRef.current
    if (text.trim()) pushComposerQueue({ text, requirementId: composerEditing?.requirementId ?? null })
  }, [composerEditing, pushComposerQueue])

  /** 编辑 = 正文回填输入框，标题在引导条里改；原来的整弹窗编辑退役，别处入口不变。 */
  const handleStartEdit = useCallback(
    async (id: string) => {
      if (!projectId) return
      if (composerEditing?.requirementId === id) return
      const requirement = await openRequirement(projectId, id)
      if (!requirement) return
      stashComposerIfNeeded()
      clearComposerDraft(projectId)
      setComposerEditing({ requirementId: requirement.id, originalText: requirement.contentMd })
      setEditingTitle(requirement.title)
      fillComposer(requirement.contentMd)
    },
    [composerEditing, fillComposer, openRequirement, projectId, stashComposerIfNeeded],
  )

  const handleExitEdit = useCallback(() => {
    if (!composerEditing) return
    const text = composerTextRef.current
    if (text.trim() && text !== composerEditing.originalText) pushComposerQueue({ text, requirementId: composerEditing.requirementId })
    setComposerEditing(null)
    setEditingTitle('')
    fillComposer('')
  }, [composerEditing, fillComposer, pushComposerQueue])

  /** 取回 = 交换：队列条目进输入框，当前内容（含正在编辑的关联）回到队尾。 */
  const handleRestoreQueueItem = useCallback(
    async (item: RequirementComposerQueueItem) => {
      if (!projectId) return
      const current = composerTextRef.current
      const remaining = composerQueue.filter((entry) => entry.id !== item.id)
      if (current.trim()) {
        const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        remaining.push({ id, text: current, requirementId: composerEditing?.requirementId ?? null })
      }
      setComposerQueue(writeComposerQueue(projectId, remaining))
      const requirement = item.requirementId ? await openRequirement(projectId, item.requirementId) : null
      if (requirement) {
        setComposerEditing({ requirementId: requirement.id, originalText: requirement.contentMd })
        setEditingTitle(requirement.title)
      } else {
        setComposerEditing(null)
        setEditingTitle('')
      }
      fillComposer(item.text)
    },
    [composerEditing, composerQueue, fillComposer, openRequirement, projectId],
  )

  const handleRemoveQueueItem = useCallback(
    (item: RequirementComposerQueueItem) => {
      if (!projectId) return
      setComposerQueue(
        writeComposerQueue(
          projectId,
          composerQueue.filter((entry) => entry.id !== item.id),
        ),
      )
    },
    [composerQueue, projectId],
  )

  const createFromDraft = useCallback(
    async (draft: RequirementComposeDraft, meta: RequirementGeneratedMeta, extraMd?: string) => {
      if (!projectId) return null
      return await createRequirement({
        projectId,
        title: meta.title,
        contentMd: extraMd ? `${draft.contentMd.trimEnd()}\n\n${extraMd.trim()}\n` : draft.contentMd,
        priority: meta.priority,
        tags: meta.tags,
        scheduleMode: meta.scheduleMode ?? undefined,
        source: 'manual',
      })
    },
    [createRequirement, projectId],
  )

  /** 发送即生成：成功直接入列表（右栏立即可就地修正），失败把选择区开进中栏查看标签，保住内容与 AI 原文。 */
  const handleCompose = useCallback(
    async (draft: RequirementComposeDraft) => {
      if (!projectId || !draft.prompt) return
      // 编辑态下发送键就是保存：标题+正文写回那条需求，不走 AI；失败退回输入框继续改。
      if (composerEditing) {
        const updated = await updateRequirement({
          projectId,
          id: composerEditing.requirementId,
          patch: { title: editingTitle.trim() || undefined, contentMd: draft.contentMd },
        })
        if (updated) {
          setComposerEditing(null)
          setEditingTitle('')
          focusRequirement(updated.id, updated.title)
        } else {
          fillComposer(draft.contentMd)
        }
        return
      }
      const requestId = `gen-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      // 手动通道不调任何 AI：直接按文本规则猜一份预填值，开进选择区让用户改完保存。
      if (composerSource === 'none') {
        setGeneration({ draft, description: draft.prompt, error: null, fallback: heuristicsRequirementMeta(draft.prompt), raw: null })
        const manualTarget: RequirementViewTarget = { kind: 'aiDraft', id: AI_DRAFT_TARGET_ID, label: t('requirement.generate.manualTabLabel') }
        setViewTarget(manualTarget)
        setViewHistory(pushViewHistory(projectId, manualTarget))
        return
      }
      inflightGenerateRef.current = { requestId, draft }
      setGenerating(true)
      // 模型看不到粘贴的图片，所以只喂正文文本；附件引用已在 draft.contentMd 里，落盘时保留。
      const result = await generateRequirementMeta({
        projectId,
        description: draft.prompt,
        source: composerSource,
        agent: composerAgentProfileId || generationFallbackAgent,
        requestId,
      })
      // 取消发送时把在途标记清掉并把文本退回输入框，这里迟到的结果直接作废。
      if (inflightGenerateRef.current?.requestId !== requestId) return
      inflightGenerateRef.current = null
      setGenerating(false)
      if (result.ok && result.meta) {
        const saved = await createFromDraft(draft, result.meta)
        if (saved) {
          setGeneration(null)
          focusRequirement(saved.id, saved.title)
          return
        }
        setGeneration({ draft, description: draft.prompt, error: t('requirement.generate.saveFailed'), fallback: result.meta, raw: null })
      } else {
        setGeneration({ draft, description: draft.prompt, error: result.error, fallback: result.fallback, raw: result.raw ?? null })
      }
      const target: RequirementViewTarget = { kind: 'aiDraft', id: AI_DRAFT_TARGET_ID, label: t('requirement.generate.tabLabel') }
      setViewTarget(target)
      setViewHistory(pushViewHistory(projectId, target))
    },
    [composerAgentProfileId, composerEditing, composerSource, generationFallbackAgent, createFromDraft, fillComposer, focusRequirement, generateRequirementMeta, projectId, t, updateRequirement, editingTitle],
  )

  /** 取消发送：主进程掐通道（abort fetch / kill agent），发出去的文本原样退回输入框。 */
  const handleCancelGenerate = useCallback(() => {
    const pending = inflightGenerateRef.current
    if (!pending) return
    inflightGenerateRef.current = null
    void window.electronAPI.cancelRequirementGenerate(pending.requestId)
    setGenerating(false)
    fillComposer(pending.draft.contentMd)
  }, [fillComposer])

  const handleComposerSourceChange = useCallback(
    (source: RequirementGenerationSource) => {
      setComposerSource(source)
      void setRequirementComposerSource(source)
    },
    [setRequirementComposerSource],
  )

  // 胶囊上要说清「点发送到底会用哪个模型/Agent」，取值规则与主进程生成通道共用一套 helper。
  const composerTargets = useMemo(
    () => ({
      cli: resolveRequirementCliTarget(composerAgentProfiles, composerAgentProfileId || generationFallbackAgent),
      model: resolveRequirementModelTarget(aiCommit),
      none: resolveRequirementManualTarget(),
    }),
    [aiCommit, composerAgentProfileId, composerAgentProfiles, generationFallbackAgent],
  )

  const handleOpenComposerSourceSettings = useCallback(
    (source: RequirementGenerationSource) => {
      if (source === 'none') return
      navigate(source === 'cli' ? '/settings/runtime' : '/settings/ai')
    },
    [navigate],
  )

  const handleGenerationSave = useCallback(
    async (draft: RequirementGenerationDraft) => {
      if (!draft.title || !generation || !projectId) return
      const saved = await createFromDraft(generation.draft, { ...draft, reason: null }, draft.appendedMd)
      if (!saved) return
      setGeneration(null)
      const next = removeViewHistoryItem(projectId, { kind: 'aiDraft', id: AI_DRAFT_TARGET_ID, label: '' })
      setViewHistory(next)
      focusRequirement(saved.id, saved.title)
    },
    [createFromDraft, focusRequirement, generation, projectId],
  )

  const handleGenerationClose = useCallback(() => {
    setGeneration(null)
    handleCloseTarget({ kind: 'aiDraft', id: AI_DRAFT_TARGET_ID, label: '' })
  }, [handleCloseTarget])

  const handleOpenDispatch = useCallback(
    async (id: string) => {
      if (!projectId) return
      const requirement = await openRequirement(projectId, id)
      if (!requirement) return
      setDispatch({ open: true, requirement, prompt: '', loading: true, result: null })
      try {
        const prompt = await window.electronAPI.previewRequirementPrompt(projectId, id)
        setDispatch((prev) => ({ ...prev, prompt, loading: false }))
      } catch {
        setDispatch((prev) => ({ ...prev, loading: false }))
      }
    },
    [openRequirement, projectId],
  )

  const handleRefreshPrompt = useCallback(async () => {
    if (!projectId || !dispatch.requirement) return
    setDispatch((prev) => ({ ...prev, loading: true }))
    try {
      const prompt = await window.electronAPI.previewRequirementPrompt(projectId, dispatch.requirement.id)
      setDispatch((prev) => ({ ...prev, prompt, loading: false }))
    } catch {
      setDispatch((prev) => ({ ...prev, loading: false }))
    }
  }, [dispatch.requirement, projectId])

  const copyText = useCallback(async (value: string) => {
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      // clipboard denied; the prompt stays visible in the dispatch dialog
    }
  }, [])

  const handleCopyPrompt = useCallback(
    async (id: string) => {
      if (!projectId) return
      try {
        const prompt = await window.electronAPI.previewRequirementPrompt(projectId, id)
        await copyText(prompt)
      } catch {
        // preview requires an existing requirement file; nothing to copy otherwise
      }
    },
    [copyText, projectId],
  )

  // 派发记录 → 会话：跳之前先现扫现认，扫出来才跳，扫不出来就地说明，不做「跳过去自己找」。
  const [dispatchSessionJump, setDispatchSessionJump] = useState<{ requirementId: string; state: 'idle' | 'busy' | 'miss' } | null>(null)
  const handleOpenDispatchedSession = useCallback(async () => {
    const dispatch = viewedRequirement?.dispatch
    if (!viewedRequirement || !dispatch?.launched) return
    const targetProjectId = dispatch.targetProjectId || projectId
    if (!targetProjectId) return
    // 内置 Agent 派发已经绑定 threadId，直接跳会话；外部 CLI 才需要现扫现认。
    if (dispatch.mechanism === 'local-agent' && dispatch.threadId) {
      navigate(`/project/${targetProjectId}/agent`, { state: { focusThreadId: dispatch.threadId } })
      return
    }
    setDispatchSessionJump({ requirementId: viewedRequirement.id, state: 'busy' })
    try {
      const match = await window.electronAPI.matchAgentHistoryDispatch({ projectId: targetProjectId, dispatchId: viewedRequirement.id })
      if (!match.ok) {
        setDispatchSessionJump({ requirementId: viewedRequirement.id, state: 'miss' })
        return
      }
      setDispatchSessionJump(null)
      navigate(`/project/${targetProjectId}/sessions`, { state: { focusSessionKey: match.sessionKey } })
    } catch {
      setDispatchSessionJump({ requirementId: viewedRequirement.id, state: 'miss' })
    }
  }, [navigate, projectId, viewedRequirement])

  const handleConfirmDispatch = useCallback(
    async ({ agent, targetProjectId }: { agent: string; targetProjectId: string }) => {
      if (!projectId || !dispatch.requirement) return
      const via = agent === REQUIREMENT_LOCAL_AGENT_ID ? 'local-agent' : undefined
      const result = await dispatchRequirement({ projectId, id: dispatch.requirement.id, agent, targetProjectId, via })
      if (!result) return
      setDispatch((prev) => ({ ...prev, result }))
    },
    [dispatch.requirement, dispatchRequirement, projectId],
  )

  /** 派发成功后直接跳到内置 Agent 的绑定会话（目标项目可能不是当前项目）。 */
  const handleOpenLocalAgentSession = useCallback(
    (threadId: string) => {
      const targetProjectId = dispatch.result?.requirement?.dispatch?.targetProjectId || dispatch.requirement?.dispatch?.targetProjectId || projectId
      if (!targetProjectId) return
      setDispatch({ open: false, requirement: null, prompt: '', loading: false, result: null })
      navigate(`/project/${targetProjectId}/agent`, { state: { focusThreadId: threadId } })
    },
    [dispatch.requirement, dispatch.result, navigate, projectId],
  )

  const handleEditorSubmit = useCallback(
    async (draft: RequirementDraft) => {
      if (!projectId) return
      await createRequirement({ projectId, ...draft, source: 'manual' })
    },
    [createRequirement, projectId],
  )

  const handleSetDefaultDispatchAgent = useCallback(
    (agent: string) => {
      void setRequirementDispatchDefaultAgent(agent)
    },
    [setRequirementDispatchDefaultAgent],
  )

  const handleOpenDir = useCallback(async () => {
    if (!projectId) return
    try {
      const dirPath = await window.electronAPI.getRequirementsDirPath(projectId)
      await window.electronAPI.openFolder(dirPath)
    } catch {
      // directory may not exist yet; the store surfaces the error message
    }
  }, [projectId])

  const handleDelete = useCallback(async () => {
    if (!projectId || !deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await removeRequirement(projectId, target.id)
    const next = removeViewHistoryItem(projectId, { id: target.id, kind: 'requirement', label: target.title })
    setViewHistory(next)
    if (viewTarget?.kind === 'requirement' && viewTarget.id === target.id) setViewTarget(next[0] ?? null)
  }, [deleteTarget, projectId, removeRequirement, viewTarget])

  const handlePriorityChange = useCallback(
    (priority: RequirementPriority) => {
      if (!projectId || !viewRequirementId) return
      void updateRequirement({ projectId, id: viewRequirementId, patch: { priority } })
    },
    [projectId, updateRequirement, viewRequirementId],
  )

  const handleStatusChange = useCallback(
    (status: RequirementStatus) => {
      if (!projectId || !viewRequirementId) return
      void setRequirementStatus(projectId, viewRequirementId, status)
    },
    [projectId, setRequirementStatus, viewRequirementId],
  )

  const handleSchedule = useCallback(
    (mode: RequirementScheduleMode) => {
      if (!projectId || !viewRequirementId) return
      void scheduleRequirement(projectId, viewRequirementId, mode)
    },
    [projectId, scheduleRequirement, viewRequirementId],
  )

  const profileNames = useMemo(() => [...new Set(aiRuntimeProfiles.map((profile) => profile.command || profile.cli || 'claude'))], [aiRuntimeProfiles])
  // 内置 Agent 通道是否可用：开关打开且至少有一个可用模型（优先 Active）。
  const localAgentModel = useMemo(() => {
    const enabled = localAgentConfig.models.filter((model) => model.enabled !== false)
    return enabled.find((model) => model.id === localAgentConfig.activeModelId) ?? enabled[0] ?? null
  }, [localAgentConfig])
  const localAgentAvailable = localAgentConfig.enabled && Boolean(localAgentModel)
  const localAgentModelName = localAgentModel ? localAgentModel.name || localAgentModel.model || null : null

  if (!project || !projectId) {
    return <div className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</div>
  }

  const viewKey = viewTarget ? `${viewTarget.kind}:${viewTarget.id}` : null
  const treeFileTargets = viewHistory.filter((item) => item.kind === 'file')
  const layoutGridStyle = isNarrowViewport ? undefined : { gridTemplateColumns: `${isTreeCollapsed ? railWidth : (treeWidth ?? 260)}px minmax(0,1fr) ${isListCollapsed ? railWidth : (listWidth ?? 360)}px` }

  const applyGrid = (treePx: number, listPx: number) => {
    const grid = layoutGridRef.current
    if (!grid) return
    grid.style.gridTemplateColumns = `${treePx}px minmax(0,1fr) ${listPx}px`
  }

  const startFiltersResize = (event: React.PointerEvent<HTMLElement>) => {
    const grid = layoutGridRef.current
    if (!grid) return
    startTreeResize(event, {
      measure: () => firstGridColumn(grid),
      apply: (width) => applyGrid(width, isListCollapsed ? railWidth : (listWidth ?? 360)),
    })
  }

  const startListResizeHandler = (event: React.PointerEvent<HTMLElement>) => {
    const grid = layoutGridRef.current
    if (!grid) return
    startListResize(event, {
      measure: () => lastGridColumn(grid),
      apply: (width) => applyGrid(isTreeCollapsed ? railWidth : (treeWidth ?? 260), width),
    })
  }

  return (
    <div className="relative flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-x-hidden">
        <div className="project-flush flex h-full min-h-0 w-full min-w-0 flex-col">
          <ProjectRouteHeader
            title={projectDisplayName(project)}
            titleTooltip={project.path}
            onBack={goBack}
            activePane="requirements"
            onPreloadPane={preloadProjectPane}
            onSelectPane={(pane) => {
              if (pane === 'requirements') return
              navigate(`/project/${projectId}/${pane}`)
            }}
            actions={
              <>
                <RequirementFilterMenu summaries={summaries} filter={filter} onFilterChange={setFilter} tags={tags} activeTag={activeTag} onTagChange={setActiveTag} t={t} />
                <button
                  type="button"
                  onClick={() => void loadProjectRequirements(projectId)}
                  title={t('requirement.action.refresh')}
                  aria-label={t('requirement.action.refresh')}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[color:var(--color-border)] text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${listStatus === 'loading' ? 'animate-spin' : ''}`} />
                </button>
                <button type="button" onClick={() => setCreateOpen(true)} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-medium text-white transition-colors hover:bg-[color:var(--color-primary-hover)]">
                  <Plus className="h-3.5 w-3.5" />
                  {t('requirement.action.new')}
                </button>
              </>
            }
          />

          {errorText && <p className="mx-6 mt-3 mb-3 shrink-0 rounded-xl bg-[color:var(--color-destructive-background)] px-3 py-2 text-xs text-[color:var(--color-destructive)] sm:mx-8">{errorText}</p>}

          <div ref={layoutGridRef} className={`grid min-h-0 flex-1 gap-[var(--component-gap)] overflow-y-auto min-[1080px]:grid-cols-[260px_minmax(0,1fr)_360px] min-[1080px]:overflow-visible ${isFlushLayout ? 'is-flush is-flush-gap' : ''}`} style={layoutGridStyle}>
            {!isNarrowViewport && isTreeCollapsed ? (
              <CollapsedSidebarRail expandLabel={t('common.sidebar.expand')} onExpand={() => setIsTreeCollapsed(false)}>
                <SidebarRailItem label={t('requirement.tree.title')} active={treeCardAnchor !== null} onClick={toggleTreeCard}>
                  <FolderTree className="h-3.5 w-3.5" strokeWidth={1.8} />
                </SidebarRailItem>
                {treeFileTargets.slice(0, 8).map((item) => (
                  <SidebarRailItem
                    key={item.id}
                    label={item.label}
                    active={viewKey === `file:${item.id}`}
                    onClick={() => {
                      handlePreviewFile(item.id)
                    }}
                  >
                    <FileText className="h-3.5 w-3.5" />
                  </SidebarRailItem>
                ))}
              </CollapsedSidebarRail>
            ) : (
              <div className={`relative min-h-0 ${isNarrowViewport ? 'hidden' : 'block'}`}>
                <RequirementFileTreePane projectId={projectId} projectPath={project.path} tree={tree} locateRequest={treeLocateRequest} activeRelativePath={viewTarget?.kind === 'file' ? viewTarget.id : null} onOpenFile={handlePreviewFile} onCollapse={() => setIsTreeCollapsed(true)} />
                {isFlushLayout ? (
                  <div className="absolute inset-y-0 right-0 z-20 flex">
                    <SidebarEdgeDivider isResizing={isTreeResizing} onToggleCollapsed={() => setIsTreeCollapsed(true)} onStartResize={startFiltersResize} />
                  </div>
                ) : (
                  <SidebarRailButton
                    side="left"
                    collapsed={false}
                    onClick={() => setIsTreeCollapsed(true)}
                    onLongPress={startFiltersResize}
                    resizing={isTreeResizing}
                    longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                    className="absolute -right-5 top-1/2 z-20 -translate-y-1/2"
                    ariaLabel={t('common.sidebar.collapse')}
                  />
                )}
              </div>
            )}

            <section className={`project-flush-main surface-card flex flex-col overflow-hidden rounded-[20px] ${isNarrowViewport ? 'h-[560px]' : 'h-full min-h-0'}`}>
              <RequirementViewerTabs targets={viewHistory} activeId={viewKey} onSelect={handleSelectTarget} onClose={handleCloseTarget} onCloseAll={handleViewerCloseAll} t={t} />
              <div className="min-h-0 flex-1 overflow-hidden">
                {viewTarget?.kind === 'aiDraft' ? (
                  generation ? (
                    <RequirementAiDraftPane
                      description={generation.description}
                      raw={generation.raw}
                      fallback={generation.fallback}
                      error={generation.error}
                      source={composerSource}
                      busy={generating}
                      onSourceChange={handleComposerSourceChange}
                      onRegenerate={() => void handleCompose(generation.draft)}
                      onSave={(draft) => void handleGenerationSave(draft)}
                      onClose={handleGenerationClose}
                      t={t}
                    />
                  ) : (
                    <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('requirement.generate.stale')}</p>
                  )
                ) : viewTarget?.kind === 'file' ? (
                  <RequirementFilePreview
                    projectId={projectId}
                    projectPath={project.path}
                    relativePath={viewTarget.id}
                    onRevealFolder={(relativePath) => revealFolder(relativePath)}
                    onOpenInCodePage={(relativePath) => {
                      void window.electronAPI.openProjectFilePath(project.path, relativePath)
                    }}
                    t={t}
                  />
                ) : viewTarget?.kind === 'requirement' ? (
                  viewedRequirement ? (
                    <RequirementDetailView
                      requirement={viewedRequirement}
                      busy={busyId !== null && busyId === viewRequirementId}
                      projectPath={project.path}
                      onPreviewFile={handlePreviewFile}
                      onRevealPath={(relativePath) => revealFolder(relativePath, 'directory')}
                      onEdit={() => viewRequirementId && void handleStartEdit(viewRequirementId)}
                      onDelete={() => setDeleteTarget(viewedRequirement)}
                      onStatusChange={handleStatusChange}
                      onPriorityChange={handlePriorityChange}
                      onSchedule={handleSchedule}
                      onDispatch={() => viewRequirementId && void handleOpenDispatch(viewRequirementId)}
                      onCopyPrompt={() => viewRequirementId && void handleCopyPrompt(viewRequirementId)}
                      onOpenSessions={() => void handleOpenDispatchedSession()}
                      dispatchSessionState={dispatchSessionJump?.requirementId === viewedRequirement?.id ? dispatchSessionJump.state : 'idle'}
                      onRevealDir={() => void handleOpenDir()}
                      t={t}
                      formatDateTime={formatDateTime}
                    />
                  ) : (
                    <p className="flex h-full items-center justify-center text-xs text-[color:var(--color-muted-foreground)]">{t('common.loading')}</p>
                  )
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-8 text-center">
                    <FileText className="h-5 w-5 text-[color:var(--color-muted-foreground)]" />
                    <p className="text-sm text-[color:var(--color-foreground)]">{t('requirement.viewer.empty')}</p>
                    <p className="text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.viewer.emptyHint')}</p>
                  </div>
                )}
              </div>
              <RequirementComposerGuides
                editing={composerEditing}
                editingTitle={editingTitle}
                onEditingTitleChange={setEditingTitle}
                onExitEdit={handleExitEdit}
                queue={composerQueue}
                requirementLabel={(id) => summaries.find((item) => item.id === id)?.title ?? ''}
                onRestore={(item) => void handleRestoreQueueItem(item)}
                onRemove={handleRemoveQueueItem}
                t={t}
              />
              <RequirementComposer
                projectId={projectId}
                projectPath={project.path}
                projectName={projectDisplayName(project)}
                source={composerSource}
                sourceTargets={composerTargets}
                generating={generating}
                editing={composerEditing !== null}
                onCancelGenerate={handleCancelGenerate}
                restoreRequest={restoreRequest}
                onTextChange={(text) => {
                  composerTextRef.current = text
                }}
                onSourceChange={handleComposerSourceChange}
                agentProfiles={composerAgentProfiles}
                agentProfileId={composerAgentProfileId}
                onAgentProfileChange={handleComposerAgentProfileChange}
                onOpenSourceSettings={handleOpenComposerSourceSettings}
                onCompose={(draft) => void handleCompose(draft)}
                onActivateReference={(reference) => void handleActivateReference(reference)}
                t={t}
              />
            </section>

            {!isNarrowViewport && isListCollapsed ? (
              <CollapsedSidebarRail side="right" expandLabel={t('common.sidebar.expand')} onExpand={() => setIsListCollapsed(false)}>
                <SidebarRailItem label={t('requirement.title')} active={listCardAnchor !== null} tooltipSide="left" onClick={toggleListCard}>
                  <ListChecks className="h-3.5 w-3.5" strokeWidth={1.8} />
                </SidebarRailItem>
                {visible.slice(0, 10).map((item) => (
                  <SidebarRailItem
                    key={item.id}
                    label={item.title}
                    tooltipSide="left"
                    active={viewKey === `requirement:${item.id}`}
                    onClick={() => {
                      handleSelectRequirement(item.id)
                    }}
                  >
                    <span className={`h-2.5 w-2.5 rounded-full ${requirementStatusDotClass(item.status)}`} />
                  </SidebarRailItem>
                ))}
              </CollapsedSidebarRail>
            ) : (
              <div className={`relative ${isNarrowViewport ? 'h-[520px]' : 'min-h-0'}`}>
                <RequirementList
                  groups={groups}
                  activeId={viewRequirementId ?? activeId ?? null}
                  busyId={busyId}
                  loading={listStatus === 'loading' || listStatus === 'idle'}
                  totalCount={visible.length}
                  onSelect={handleSelectRequirement}
                  onAdvance={(id, status) => void setRequirementStatus(projectId, id, status)}
                  onScheduleTonight={(id) => void scheduleRequirement(projectId, id, 'tonight')}
                  onDispatch={(id) => void handleOpenDispatch(id)}
                  t={t}
                />
                {!isNarrowViewport &&
                  (isFlushLayout ? (
                    <div className="absolute inset-y-0 left-0 z-20 flex">
                      <SidebarEdgeDivider isResizing={isListResizing} onToggleCollapsed={() => setIsListCollapsed(true)} onStartResize={startListResizeHandler} />
                    </div>
                  ) : (
                    <SidebarRailButton
                      side="right"
                      collapsed={false}
                      onClick={() => setIsListCollapsed(true)}
                      onLongPress={startListResizeHandler}
                      resizing={isListResizing}
                      longPressMs={PROJECT_SIDEBAR_RESIZE_LONG_PRESS_MS}
                      className="absolute -left-5 top-1/2 z-20 -translate-y-1/2"
                      ariaLabel={t('common.sidebar.collapse')}
                    />
                  ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {treeCardAnchor && isTreeCollapsed && !isNarrowViewport && (
        <CollapsedSidebarCard
          anchorElement={treeCardAnchor}
          railWidth={railWidth}
          side="left"
          title={t('requirement.tree.title')}
          width={320}
          maxHeight={560}
          expandLabel={t('common.sidebar.expand')}
          onExpand={() => {
            setIsTreeCollapsed(false)
            setTreeCardAnchor(null)
          }}
          onClose={() => setTreeCardAnchor(null)}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px]">
            <RequirementFileTreePane projectId={projectId} projectPath={project.path} tree={tree} locateRequest={treeLocateRequest} activeRelativePath={viewTarget?.kind === 'file' ? viewTarget.id : null} onOpenFile={handlePreviewFile} onCollapse={() => setTreeCardAnchor(null)} />
          </div>
        </CollapsedSidebarCard>
      )}

      {listCardAnchor && isListCollapsed && !isNarrowViewport && (
        <CollapsedSidebarCard
          anchorElement={listCardAnchor}
          railWidth={railWidth}
          side="right"
          title={t('requirement.title')}
          width={380}
          maxHeight={560}
          expandLabel={t('common.sidebar.expand')}
          onExpand={() => {
            setIsListCollapsed(false)
            setListCardAnchor(null)
          }}
          onClose={() => setListCardAnchor(null)}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[16px]">
            <RequirementList
              groups={groups}
              activeId={viewRequirementId ?? activeId ?? null}
              busyId={busyId}
              loading={listStatus === 'loading' || listStatus === 'idle'}
              totalCount={visible.length}
              onSelect={handleSelectRequirement}
              onAdvance={(id, status) => void setRequirementStatus(projectId, id, status)}
              onScheduleTonight={(id) => void scheduleRequirement(projectId, id, 'tonight')}
              onDispatch={(id) => void handleOpenDispatch(id)}
              t={t}
            />
          </div>
        </CollapsedSidebarCard>
      )}

      <RequirementEditorDialog open={createOpen} projectPath={project.path} onClose={() => setCreateOpen(false)} onSubmit={handleEditorSubmit} t={t} />

      <RequirementDispatchDialog
        open={dispatch.open}
        requirement={dispatch.requirement}
        prompt={dispatch.prompt}
        loadingPrompt={dispatch.loading}
        profiles={aiRuntimeProfiles}
        providerAvailability={providerAvailability}
        projects={projects}
        defaultAgent={profileNames[0] ?? 'claude'}
        configuredDefaultAgent={configuredDispatchAgent}
        defaultProjectId={projectId}
        busy={busyId !== null && busyId === dispatch.requirement?.id}
        result={dispatch.result}
        localAgentAvailable={localAgentAvailable}
        localAgentModelName={localAgentModelName}
        onRefreshPrompt={() => void handleRefreshPrompt()}
        onCopy={(prompt) => void copyText(prompt)}
        onDispatch={handleConfirmDispatch}
        onOpenLocalAgentSession={handleOpenLocalAgentSession}
        onSetDefaultAgent={handleSetDefaultDispatchAgent}
        onClose={() => setDispatch({ open: false, requirement: null, prompt: '', loading: false, result: null })}
        t={t}
      />

      <ModalShell open={deleteTarget !== null} onClose={() => setDeleteTarget(null)} widthClassName="max-w-[420px]" ariaLabel={t('requirement.action.delete')}>
        <div className="flex flex-col gap-4 p-5">
          <div>
            <h3 className="text-sm font-semibold text-[color:var(--color-foreground)]">{t('requirement.delete.title')}</h3>
            <p className="mt-1 text-xs leading-relaxed text-[color:var(--color-muted-foreground)]">{t('requirement.delete.hint', { title: deleteTarget?.title ?? '' })}</p>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => setDeleteTarget(null)} className="rounded-full px-3 py-1.5 text-xs text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
              {t('common.cancel')}
            </button>
            <button type="button" onClick={() => void handleDelete()} className="rounded-full bg-[color:var(--color-destructive)] px-3.5 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90">
              {t('requirement.action.delete')}
            </button>
          </div>
        </div>
      </ModalShell>
    </div>
  )
}

function firstGridColumn(grid: HTMLDivElement) {
  const track = window.getComputedStyle(grid).gridTemplateColumns.split(' ')[0]
  const parsed = Number.parseFloat(track)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function lastGridColumn(grid: HTMLDivElement) {
  const tracks = window.getComputedStyle(grid).gridTemplateColumns.split(' ')
  const parsed = Number.parseFloat(tracks[tracks.length - 1])
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}
