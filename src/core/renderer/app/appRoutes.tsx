import { Bot, Code2, FileSearch, FileText, FolderOpen, GraduationCap, Home, ListChecks, type LucideIcon, MessagesSquare, Route as RouteIcon, Settings as SettingsIcon } from 'lucide-react'
import { lazy, type ReactNode } from 'react'
import { Navigate, useParams } from 'react-router-dom'
import type { ProjectPaneTab } from '../components/ProjectPaneTabs'
import { loadAgentPageModule, loadDetailPageModule, loadFilePreviewPageModule, loadGlobalAgentsPageModule, loadHomePageModule, loadLearningCenterPageModule, loadRequirementsPageModule, loadSessionsPageModule, loadSettingsPageModule, loadTranscriptPageModule } from '../lib/projectPagePreload'
import { DEFAULT_SETTINGS_SECTION, SETTINGS_SECTIONS, type Section } from '../pages/settings/settings.types'

const HomePage = lazy(() => loadHomePageModule().then((module) => ({ default: module.HomePage })))
const DetailPage = lazy(() => loadDetailPageModule().then((module) => ({ default: module.DetailPage })))
const TranscriptPage = lazy(() => loadTranscriptPageModule().then((module) => ({ default: module.TranscriptPage })))
const SessionsPage = lazy(() => loadSessionsPageModule().then((module) => ({ default: module.SessionsPage })))
const RequirementsPage = lazy(() => loadRequirementsPageModule().then((module) => ({ default: module.RequirementsPage })))
const AgentPage = lazy(() => loadAgentPageModule().then((module) => ({ default: module.AgentPage })))
const GlobalAgentsPage = lazy(() => loadGlobalAgentsPageModule().then((module) => ({ default: module.GlobalAgentsPage })))
const SettingsPage = lazy(() => loadSettingsPageModule().then((module) => ({ default: module.SettingsPage })))
const LearningCenterPage = lazy(() => loadLearningCenterPageModule().then((module) => ({ default: module.LearningCenterPage })))
const FilePreviewPage = lazy(() => loadFilePreviewPageModule().then((module) => ({ default: module.FilePreviewPage })))

function ProjectDetailRoute() {
  const { projectId } = useParams<{ projectId: string }>()
  return <DetailPage key={projectId ?? 'unknown-project'} />
}

function ProjectTranscriptRoute() {
  const { projectId } = useParams<{ projectId: string }>()
  return <TranscriptPage key={projectId ?? 'unknown-project'} />
}

function ProjectSessionsRoute() {
  const { projectId } = useParams<{ projectId: string }>()
  return <SessionsPage key={projectId ?? 'unknown-project'} />
}

function ProjectRequirementsRoute() {
  const { projectId } = useParams<{ projectId: string }>()
  return <RequirementsPage key={projectId ?? 'unknown-project'} />
}

function ProjectAgentRoute() {
  const { projectId } = useParams<{ projectId: string }>()
  return <AgentPage key={projectId ?? 'unknown-project'} />
}

export type RouteCatalogGroupId = 'base' | 'project' | 'settings'

export type RouteCatalogIconName = 'home' | 'learning' | 'preview' | 'agents' | 'project' | 'code' | 'ai' | 'transcript' | 'sessions' | 'requirements' | 'agent' | 'settings' | 'route'

export const ROUTE_CATALOG_ICON_MAP: Record<RouteCatalogIconName, LucideIcon> = {
  home: Home,
  learning: GraduationCap,
  preview: FileSearch,
  agents: Bot,
  project: FolderOpen,
  code: Code2,
  ai: Bot,
  transcript: FileText,
  sessions: MessagesSquare,
  requirements: ListChecks,
  agent: Bot,
  settings: SettingsIcon,
  route: RouteIcon,
}

type RouteCatalogTarget = { kind: 'path'; path: string } | { kind: 'project'; segment?: string; preloadPane?: ProjectPaneTab }

export type RouteCatalogMeta = {
  id: string
  groupId: RouteCatalogGroupId
  icon: RouteCatalogIconName
  labelKey: string
  descriptionKey: string
  /** 覆盖默认的 route.path，用于参数路由展开成具体目录项。 */
  pattern?: string
  target: RouteCatalogTarget
}

export type AppRouteDefinition = {
  id: string
  path: string
  element: ReactNode
  /** 目录项与路由同处一处注册；技术路由显式标记 hidden，避免新增路由时漏进目录。 */
  catalog: readonly RouteCatalogMeta[] | 'hidden'
}

export type RouteCatalogEntry = {
  id: string
  groupId: RouteCatalogGroupId
  icon: RouteCatalogIconName
  label: string
  pattern: string
  description: string
  targetPath: string | null
  targetLabel?: string
  disabledReason?: string
  projectId?: string
  preloadPane?: ProjectPaneTab
}

export type RouteCatalogBuildContext = {
  t: (key: string) => string
  projectId?: string
  projectTargetLabel: string
  projectDisabledReason?: string
}

const settingsDescriptionKeyBySection: Record<Section, string> = {
  general: 'common.routeCatalog.settingsDescriptions.general',
  shortcuts: 'common.routeCatalog.settingsDescriptions.shortcuts',
  agents: 'common.routeCatalog.settingsDescriptions.agents',
  models: 'common.routeCatalog.settingsDescriptions.models',
  features: 'common.routeCatalog.settingsDescriptions.features',
  runtime: 'common.routeCatalog.settingsDescriptions.runtime',
  transcripts: 'common.routeCatalog.settingsDescriptions.transcripts',
  extensions: 'common.routeCatalog.settingsDescriptions.extensions',
  data: 'common.routeCatalog.settingsDescriptions.data',
  logs: 'common.routeCatalog.settingsDescriptions.logs',
  about: 'common.routeCatalog.settingsDescriptions.about',
  remote: 'common.routeCatalog.settingsDescriptions.remote',
}

const settingsCatalogEntries: RouteCatalogMeta[] = [
  ...SETTINGS_SECTIONS.map((section) => ({
    id: `settings-${section}`,
    groupId: 'settings' as const,
    icon: 'settings' as const,
    labelKey: `settings.sections.${section}`,
    descriptionKey: settingsDescriptionKeyBySection[section],
    pattern: `/settings/${section}`,
    target: { kind: 'path' as const, path: `/settings/${section}` },
  })),
  {
    id: 'settings-ai-runtime-alias',
    groupId: 'settings',
    icon: 'route',
    labelKey: 'common.routeCatalog.routes.settingsAiRuntimeAliasLabel',
    descriptionKey: 'common.routeCatalog.routes.settingsAiRuntimeAliasDescription',
    pattern: '/settings/ai-runtime',
    target: { kind: 'path', path: '/settings/ai-runtime' },
  },
  {
    id: 'settings-codex-alias',
    groupId: 'settings',
    icon: 'route',
    labelKey: 'common.routeCatalog.routes.settingsCodexAliasLabel',
    descriptionKey: 'common.routeCatalog.routes.settingsCodexAliasDescription',
    pattern: '/settings/codex',
    target: { kind: 'path', path: '/settings/codex' },
  },
]

/** 路由注册表：App 渲染与路由目录都从这里取，新增路由只改这一处。 */
export const APP_ROUTES: readonly AppRouteDefinition[] = [
  {
    id: 'home',
    path: '/',
    element: <HomePage />,
    catalog: [
      {
        id: 'home',
        groupId: 'base',
        icon: 'home',
        labelKey: 'common.routeCatalog.routes.homeLabel',
        descriptionKey: 'common.routeCatalog.routes.homeDescription',
        target: { kind: 'path', path: '/' },
      },
    ],
  },
  {
    id: 'learning',
    path: '/learning',
    element: <LearningCenterPage />,
    catalog: [
      {
        id: 'learning',
        groupId: 'base',
        icon: 'learning',
        labelKey: 'common.routeCatalog.routes.learningLabel',
        descriptionKey: 'common.routeCatalog.routes.learningDescription',
        target: { kind: 'path', path: '/learning' },
      },
    ],
  },
  {
    id: 'preview',
    path: '/preview',
    element: <FilePreviewPage />,
    catalog: [
      {
        id: 'preview',
        groupId: 'base',
        icon: 'preview',
        labelKey: 'common.routeCatalog.routes.previewLabel',
        descriptionKey: 'common.routeCatalog.routes.previewDescription',
        target: { kind: 'path', path: '/preview' },
      },
    ],
  },
  {
    id: 'agents',
    path: '/agents',
    element: <GlobalAgentsPage />,
    catalog: [
      {
        id: 'agents',
        groupId: 'base',
        icon: 'agents',
        labelKey: 'common.routeCatalog.routes.agentsLabel',
        descriptionKey: 'common.routeCatalog.routes.agentsDescription',
        target: { kind: 'path', path: '/agents' },
      },
    ],
  },
  {
    id: 'project-default',
    path: '/project/:projectId',
    element: <Navigate to="code" replace />,
    catalog: [
      {
        id: 'project-default',
        groupId: 'project',
        icon: 'project',
        labelKey: 'common.routeCatalog.routes.projectDefaultLabel',
        descriptionKey: 'common.routeCatalog.routes.projectDefaultDescription',
        target: { kind: 'project', preloadPane: 'code' },
      },
    ],
  },
  {
    id: 'project-pane',
    path: '/project/:projectId/:pane',
    element: <ProjectDetailRoute />,
    catalog: [
      {
        id: 'project-code',
        groupId: 'project',
        icon: 'code',
        labelKey: 'common.routeCatalog.routes.projectCodeLabel',
        descriptionKey: 'common.routeCatalog.routes.projectCodeDescription',
        pattern: '/project/:projectId/code',
        target: { kind: 'project', segment: 'code', preloadPane: 'code' },
      },
      {
        id: 'project-aicommit',
        groupId: 'project',
        icon: 'ai',
        labelKey: 'common.routeCatalog.routes.projectAiCommitLabel',
        descriptionKey: 'common.routeCatalog.routes.projectAiCommitDescription',
        pattern: '/project/:projectId/aicommit',
        target: { kind: 'project', segment: 'aicommit', preloadPane: 'aicommit' },
      },
      {
        id: 'project-git-alias',
        groupId: 'project',
        icon: 'route',
        labelKey: 'common.routeCatalog.routes.projectGitAliasLabel',
        descriptionKey: 'common.routeCatalog.routes.projectGitAliasDescription',
        pattern: '/project/:projectId/git',
        target: { kind: 'project', segment: 'git', preloadPane: 'aicommit' },
      },
    ],
  },
  {
    id: 'project-transcript',
    path: '/project/:projectId/transcript',
    element: <ProjectTranscriptRoute />,
    catalog: [
      {
        id: 'project-transcript',
        groupId: 'project',
        icon: 'transcript',
        labelKey: 'common.routeCatalog.routes.projectTranscriptLabel',
        descriptionKey: 'common.routeCatalog.routes.projectTranscriptDescription',
        target: { kind: 'project', segment: 'transcript', preloadPane: 'transcript' },
      },
    ],
  },
  {
    id: 'project-sessions',
    path: '/project/:projectId/sessions',
    element: <ProjectSessionsRoute />,
    catalog: [
      {
        id: 'project-sessions',
        groupId: 'project',
        icon: 'sessions',
        labelKey: 'common.routeCatalog.routes.projectSessionsLabel',
        descriptionKey: 'common.routeCatalog.routes.projectSessionsDescription',
        target: { kind: 'project', segment: 'sessions', preloadPane: 'sessions' },
      },
    ],
  },
  {
    id: 'project-requirements',
    path: '/project/:projectId/requirements',
    element: <ProjectRequirementsRoute />,
    catalog: [
      {
        id: 'project-requirements',
        groupId: 'project',
        icon: 'requirements',
        labelKey: 'common.routeCatalog.routes.projectRequirementsLabel',
        descriptionKey: 'common.routeCatalog.routes.projectRequirementsDescription',
        target: { kind: 'project', segment: 'requirements', preloadPane: 'requirements' },
      },
    ],
  },
  {
    id: 'project-agent',
    path: '/project/:projectId/agent',
    element: <ProjectAgentRoute />,
    catalog: [
      {
        id: 'project-agent',
        groupId: 'project',
        icon: 'agent',
        labelKey: 'common.routeCatalog.routes.projectAgentLabel',
        descriptionKey: 'common.routeCatalog.routes.projectAgentDescription',
        target: { kind: 'project', segment: 'agent', preloadPane: 'agent' },
      },
    ],
  },
  {
    id: 'settings-default',
    path: '/settings',
    element: <Navigate to={`/settings/${DEFAULT_SETTINGS_SECTION}`} replace />,
    catalog: [
      {
        id: 'settings-default',
        groupId: 'settings',
        icon: 'settings',
        labelKey: 'common.routeCatalog.routes.settingsDefaultLabel',
        descriptionKey: 'common.routeCatalog.routes.settingsDefaultDescription',
        target: { kind: 'path', path: `/settings/${DEFAULT_SETTINGS_SECTION}` },
      },
    ],
  },
  {
    id: 'settings-section',
    path: '/settings/:section',
    element: <SettingsPage />,
    catalog: settingsCatalogEntries,
  },
]

function resolveCatalogTarget(target: RouteCatalogTarget, context: RouteCatalogBuildContext): Pick<RouteCatalogEntry, 'targetPath' | 'targetLabel' | 'disabledReason' | 'projectId' | 'preloadPane'> {
  if (target.kind === 'path') {
    return { targetPath: target.path }
  }

  return {
    targetPath: context.projectId ? `/project/${context.projectId}${target.segment ? `/${target.segment}` : ''}` : null,
    targetLabel: context.projectTargetLabel,
    disabledReason: context.projectDisabledReason,
    projectId: context.projectId,
    preloadPane: target.preloadPane,
  }
}

export function buildRouteCatalogEntries(context: RouteCatalogBuildContext): RouteCatalogEntry[] {
  const entries: RouteCatalogEntry[] = []

  for (const route of APP_ROUTES) {
    if (route.catalog === 'hidden') continue

    for (const meta of route.catalog) {
      entries.push({
        id: meta.id,
        groupId: meta.groupId,
        icon: meta.icon,
        label: context.t(meta.labelKey),
        pattern: meta.pattern ?? route.path,
        description: context.t(meta.descriptionKey),
        ...resolveCatalogTarget(meta.target, context),
      })
    }
  }

  return entries
}
