import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { AppViewPath } from '../../shared/types'
import { WorkspaceManagerDialog } from '../components/ProjectMetaDialog'
import { useLocale } from '../i18n'
import { projectDisplayName, projectDisplayType } from '../lib/projectDisplay'
import { detectProjectEnvironment, type ProjectEnvironment, projectEnvironmentLabel } from '../lib/projectEnvironment'
import { useAppStore } from '../stores/appStore'
import { HomeEmptyState } from './home/HomeEmptyState'
import { HomeProjectsContent } from './home/HomeProjectsContent'
import { HomeToolbar } from './home/HomeToolbar'
import type { EnvGroup, EnvGroupKey } from './home/home.types'

export function HomePage() {
  const locale = useLocale()
  const location = useLocation()
  const projects = useAppStore((s) => s.projects)
  const folders = useAppStore((s) => s.folders)
  const tags = useAppStore((s) => s.tags)
  const isAppReady = useAppStore((s) => s.isAppReady)
  const config = useAppStore((s) => s.config)
  const sessions = useAppStore((s) => s.sessions)
  const processes = useAppStore((s) => s.processes)
  const searchQuery = useAppStore((s) => s.searchQuery)
  const classifierFilter = useAppStore((s) => s.homeClassifierFilter)
  const homeDefaultFilterApplied = useAppStore((s) => s.homeDefaultFilterApplied)
  const setSearchQuery = useAppStore((s) => s.setSearchQuery)
  const setClassifierFilter = useAppStore((s) => s.setHomeClassifierFilter)
  const markHomeDefaultFilterApplied = useAppStore((s) => s.markHomeDefaultFilterApplied)
  const addProject = useAppStore((s) => s.addProject)
  const openMarkdownDocument = useAppStore((s) => s.openMarkdownDocument)
  const toggleTerminalCollection = useAppStore((s) => s.toggleTerminalCollection)
  const updateLastOpened = useAppStore((s) => s.updateLastOpened)
  const createFolder = useAppStore((s) => s.createFolder)
  const renameFolder = useAppStore((s) => s.renameFolder)
  const removeFolder = useAppStore((s) => s.removeFolder)
  const reorderFolders = useAppStore((s) => s.reorderFolders)
  const createTag = useAppStore((s) => s.createTag)
  const renameTag = useAppStore((s) => s.renameTag)
  const removeTag = useAppStore((s) => s.removeTag)
  const reorderTags = useAppStore((s) => s.reorderTags)
  const setStartupDefaultFilter = useAppStore((s) => s.setStartupDefaultFilter)
  const navigate = useNavigate()

  const searchRef = useRef<HTMLInputElement>(null)
  const [searchFocusRequest, setSearchFocusRequest] = useState(0)
  const [workspaceDialogOpen, setWorkspaceDialogOpen] = useState(false)
  const lastGestureResetAtRef = useRef<number>(0)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        // 搜索框在头部悬浮卡里，先请求展开，再由 HomeToolbar 聚焦。
        setSearchFocusRequest((count) => count + 1)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!isAppReady || homeDefaultFilterApplied) return
    markHomeDefaultFilterApplied()

    const defaultFilter = config.startupDefaultFilter
    if (!defaultFilter) return

    if (defaultFilter.type === 'folder') {
      const exists = folders.some((folder) => folder.id === defaultFilter.folderId)
      if (!exists) {
        void setStartupDefaultFilter(undefined)
        return
      }
      setClassifierFilter(defaultFilter)
      return
    }

    if (defaultFilter.type === 'tag') {
      const exists = tags.some((tag) => tag.id === defaultFilter.tagId)
      if (!exists) {
        void setStartupDefaultFilter(undefined)
        return
      }
      setClassifierFilter(defaultFilter)
      return
    }

    setClassifierFilter(defaultFilter)
  }, [config.startupDefaultFilter, folders, homeDefaultFilterApplied, isAppReady, markHomeDefaultFilterApplied, setClassifierFilter, setStartupDefaultFilter, tags])

  useEffect(() => {
    const marker = (location.state as { gestureResetToStartupDefault?: number } | null)?.gestureResetToStartupDefault
    if (!marker || marker === lastGestureResetAtRef.current) return
    lastGestureResetAtRef.current = marker

    setSearchQuery('')

    const defaultFilter = config.startupDefaultFilter
    if (!defaultFilter) {
      setClassifierFilter({ type: 'all' })
      return
    }

    if (defaultFilter.type === 'folder') {
      const exists = folders.some((folder) => folder.id === defaultFilter.folderId)
      setClassifierFilter(exists ? defaultFilter : { type: 'all' })
      return
    }

    if (defaultFilter.type === 'tag') {
      const exists = tags.some((tag) => tag.id === defaultFilter.tagId)
      setClassifierFilter(exists ? defaultFilter : { type: 'all' })
      return
    }

    setClassifierFilter(defaultFilter)
  }, [config.startupDefaultFilter, folders, location.state, setClassifierFilter, setSearchQuery, tags])

  const filteredProjects = useMemo(() => {
    if (!searchQuery.trim()) return projects
    const q = searchQuery.toLowerCase().trim()
    return projects.filter((p) => p.name.toLowerCase().includes(q) || projectDisplayName(p).toLowerCase().includes(q) || p.path.toLowerCase().includes(q) || p.type.toLowerCase().includes(q) || projectDisplayType(p).toLowerCase().includes(q))
  }, [projects, searchQuery])

  const envByPath = useMemo(() => {
    const map = new Map<string, ProjectEnvironment>()
    for (const p of filteredProjects) {
      map.set(p.path, detectProjectEnvironment(p.path))
    }
    return map
  }, [filteredProjects])

  const filteredByClassifier = useMemo(() => {
    switch (classifierFilter.type) {
      case 'all':
        return filteredProjects
      case 'pinned':
        return filteredProjects.filter((p) => Boolean(p.pinned))
      case 'running':
        return filteredProjects.filter((p) => {
          const status = processes[p.id]?.status
          return status === 'running' || status === 'stopping'
        })
      case 'uncategorized':
        return filteredProjects.filter((p) => !p.folderId)
      case 'folder':
        return filteredProjects.filter((p) => p.folderId === classifierFilter.folderId)
      case 'tag':
        return filteredProjects.filter((p) => (p.tagIds ?? []).includes(classifierFilter.tagId))
      default:
        return filteredProjects
    }
  }, [classifierFilter, filteredProjects, processes])

  const pinnedProjects = useMemo(() => filteredByClassifier.filter((p) => p.pinned), [filteredByClassifier])
  const recentProjects = useMemo(() => filteredByClassifier.filter((p) => !p.pinned), [filteredByClassifier])

  const groupedRecentProjects = useMemo(() => {
    const groupOrder: EnvGroupKey[] = ['ubuntu', 'windows', 'other']
    const groups: Record<EnvGroupKey, EnvGroup> = {
      ubuntu: { key: 'ubuntu', label: projectEnvironmentLabel('ubuntu', locale), projects: [] },
      windows: { key: 'windows', label: projectEnvironmentLabel('windows', locale), projects: [] },
      other: { key: 'other', label: locale === 'zh-CN' ? '其他' : 'Other', projects: [] },
    }

    for (const p of recentProjects) {
      const env = envByPath.get(p.path) ?? 'unknown'
      if (env === 'ubuntu' || env === 'windows') {
        groups[env].projects.push(p)
      } else {
        groups.other.projects.push(p)
      }
    }

    return groupOrder.map((k) => groups[k]).filter((g) => g.projects.length > 0)
  }, [recentProjects, envByPath, locale])

  const runningCount = useMemo(() => Object.values(sessions).filter((s) => s.status !== 'stopped').length, [sessions])

  const classifierCounts = useMemo(() => {
    const byFolder: Record<string, number> = {}
    const byTag: Record<string, number> = {}

    for (const p of filteredProjects) {
      if (p.folderId) {
        byFolder[p.folderId] = (byFolder[p.folderId] ?? 0) + 1
      }
      for (const tagId of p.tagIds ?? []) {
        byTag[tagId] = (byTag[tagId] ?? 0) + 1
      }
    }

    return {
      all: filteredProjects.length,
      pinned: filteredProjects.filter((p) => Boolean(p.pinned)).length,
      running: filteredProjects.filter((p) => {
        const status = processes[p.id]?.status
        return status === 'running' || status === 'stopping'
      }).length,
      uncategorized: filteredProjects.filter((p) => !p.folderId).length,
      byFolder,
      byTag,
    }
  }, [filteredProjects, processes])

  const handleAddFolder = useCallback(async () => {
    const dirPath = await window.electronAPI.selectDirectory()
    if (dirPath) await addProject(dirPath)
  }, [addProject])

  const handleOpenMarkdown = useCallback(async () => {
    const filePath = await window.electronAPI.selectMarkdownDocument()
    if (!filePath) return
    navigate('/markdown')
    await openMarkdownDocument(filePath)
  }, [navigate, openMarkdownDocument])

  const handleSelect = useCallback(
    (id: string) => {
      updateLastOpened(id)
      navigate(`/project/${id}/code`)
    },
    [updateLastOpened, navigate],
  )

  const openView = useCallback(
    async (viewPath: AppViewPath) => {
      if (await window.electronAPI.hasAppViewWindow(viewPath)) {
        await window.electronAPI.openAppViewWindow(viewPath)
        return
      }
      navigate(viewPath)
    },
    [navigate],
  )

  const openViewInSeparateWindow = useCallback(async (viewPath: AppViewPath) => {
    await window.electronAPI.openAppViewWindow(viewPath)
  }, [])

  if (!isAppReady) {
    return <div className="h-full" />
  }

  return (
    <div className="h-full flex flex-col">
      <HomeToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onAddFolder={() => {
          void handleAddFolder()
        }}
        onLearningCenterClick={() => {
          void openView('/learning')
        }}
        onMarkdownClick={() => {
          void openView('/markdown')
        }}
        onOpenTerminalPanel={() => {
          void toggleTerminalCollection()
        }}
        onOpenInSeparateWindow={(viewPath) => {
          void openViewInSeparateWindow(viewPath)
        }}
        onSettingsClick={() => navigate('/settings')}
        onManageWorkspace={() => setWorkspaceDialogOpen(true)}
        searchRef={searchRef}
        searchFocusRequest={searchFocusRequest}
      />

      {projects.length === 0 ? (
        <HomeEmptyState
          onAddFolder={() => {
            void handleAddFolder()
          }}
          onOpenMarkdown={() => {
            void handleOpenMarkdown()
          }}
        />
      ) : (
        <HomeProjectsContent
          folders={folders}
          tags={tags}
          configStartupDefaultFilter={config.startupDefaultFilter}
          classifierFilter={classifierFilter}
          classifierCounts={classifierCounts}
          setClassifierFilter={setClassifierFilter}
          reorderFolders={reorderFolders}
          reorderTags={reorderTags}
          setStartupDefaultFilter={setStartupDefaultFilter}
          pinnedProjects={pinnedProjects}
          recentProjects={recentProjects}
          groupedRecentProjects={groupedRecentProjects}
          filteredProjectsCount={filteredProjects.length}
          runningCount={runningCount}
          onSelect={handleSelect}
          searchQuery={searchQuery}
        />
      )}

      <WorkspaceManagerDialog open={workspaceDialogOpen} folders={folders} tags={tags} onClose={() => setWorkspaceDialogOpen(false)} onCreateFolder={createFolder} onRenameFolder={renameFolder} onRemoveFolder={removeFolder} onCreateTag={createTag} onRenameTag={renameTag} onRemoveTag={removeTag} />
    </div>
  )
}
