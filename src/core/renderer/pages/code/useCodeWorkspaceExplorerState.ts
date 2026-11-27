import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ProjectFileContentSearchResponse, ProjectFileNode } from '../../../shared/types'
import { contentSearchScopeKey, parseContentSearchScopeGlobs } from './code.contentSearchScope'
import { collectTopLevelDirectories } from './code.tree'
import type { FileSearchLineTarget } from './code.types'
import { useProjectTreeExplorer } from './useProjectTreeExplorer'

export type ContentSearchScopePreset = {
  id: string
  label: string
  hint: string
  scopeInput: string
  title: string
}

const CONTENT_SEARCH_ROOT_SCOPE_CANDIDATES = ['src', 'app', 'packages', 'docs', 'test', 'tests', 'spec', 'scripts']
// 文件搜索行号后缀：`path:2032` 或 `path:2032-2087`，冒号前必须有非空路径。
const FILE_SEARCH_LINE_TARGET_RE = /^(.+):(\d+)(?:-(\d+))?$/

export function parseFileSearchLineTarget(query: string): { lineTarget: FileSearchLineTarget | null; searchQuery: string } {
  const normalized = query.trim()
  const match = FILE_SEARCH_LINE_TARGET_RE.exec(normalized)
  if (!match) return { lineTarget: null, searchQuery: normalized }

  const startLine = Number.parseInt(match[2], 10)
  const endLine = match[3] ? Number.parseInt(match[3], 10) : startLine
  if (!Number.isFinite(startLine) || startLine < 1) return { lineTarget: null, searchQuery: normalized }
  return {
    lineTarget: { startLine: Math.min(startLine, endLine), endLine: Math.max(startLine, endLine) },
    searchQuery: match[1].trim(),
  }
}
const CONTENT_SEARCH_ROOT_SCOPE_LABELS: Record<string, string> = {
  src: 'Source',
  app: 'App',
  packages: 'Packages',
  docs: 'Docs',
  test: 'Tests',
  tests: 'Tests',
  spec: 'Specs',
  scripts: 'Scripts',
}

function directoryFromRelativePath(relativePath: string | null | undefined): string {
  const normalized = (relativePath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!normalized) return ''
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return ''
  return normalized.slice(0, index)
}

function fileNameFromRelativePath(relativePath: string | null | undefined): string {
  const normalized = (relativePath ?? '').replace(/\\/g, '/')
  const segments = normalized.split('/')
  return segments[segments.length - 1] || normalized
}

function extensionFromRelativePath(relativePath: string | null | undefined): string {
  const fileName = fileNameFromRelativePath(relativePath)
  const dotIndex = fileName.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === fileName.length - 1) return ''
  return fileName.slice(dotIndex + 1).toLowerCase()
}

type UseCodeWorkspaceExplorerStateOptions = {
  activePane: 'code' | 'aicommit'
  activeRelativePath: string | null
  contentSearchScopeInput: string
  projectPath: string
  /** 设置页可配置的文件树自动加载上限；变化时解除既有 block 并重新决策。 */
  treeAutoLoadFileLimit?: number
  treeAutoLoadPaused?: boolean
  /**
   * Store 中的 remembered 展开集合（project.codeSession.expandedDirectories）。
   * 仅作初值来源：快照缺失时回退 store（D30 三态），之后 state 为权威。
   */
  rememberedDirectories?: string[]
  /** 持久化 remembered 集合（经 setProjectCodeSession → 主进程协调器统一防抖落盘） */
  onPersistRememberedDirectories?: (paths: string[]) => void
}

/**
 * 代码页工作区状态：树加载本身复用共享层 useProjectTreeExplorer（与需求页同源），
 * 本 hook 只保留代码页专属能力——文件搜索、内容搜索及其预设、自动加载上限决策与会话持久化。
 */
export function useCodeWorkspaceExplorerState({ activePane, activeRelativePath, contentSearchScopeInput, projectPath, treeAutoLoadFileLimit, treeAutoLoadPaused = false, rememberedDirectories: rememberedDirectoriesProp, onPersistRememberedDirectories }: UseCodeWorkspaceExplorerStateOptions) {
  const [fileSearchQuery, setFileSearchQuery] = useState('')
  const [searchResultNodes, setSearchResultNodes] = useState<ProjectFileNode[]>([])
  const [fileSearchRefreshRequest, setFileSearchRefreshRequest] = useState(0)
  const [isSearchingFiles, setIsSearchingFiles] = useState(false)
  const [fileSearchError, setFileSearchError] = useState<string | null>(null)
  const [contentSearchQuery, setContentSearchQuery] = useState('')
  const [contentSearchCaseSensitive, setContentSearchCaseSensitive] = useState(false)
  const [isContentSearchAdvancedOpen, setIsContentSearchAdvancedOpen] = useState(false)
  const [contentSearchResult, setContentSearchResult] = useState<ProjectFileContentSearchResponse>({
    files: [],
    totalMatches: 0,
    limited: false,
  })
  const [isSearchingContent, setIsSearchingContent] = useState(false)
  const [contentSearchError, setContentSearchError] = useState<string | null>(null)

  const searchRequestSeqRef = useRef(0)
  const contentSearchRequestSeqRef = useRef(0)

  const explorer = useProjectTreeExplorer({
    projectPath,
    loadPaused: treeAutoLoadPaused,
    autoLoadFileLimit: treeAutoLoadFileLimit,
    rememberedDirectories: rememberedDirectoriesProp,
    onPersistRememberedDirectories,
    // 树内容重新装配/清空时，绑在旧内容上的搜索结果与错误态一并作废。
    onRootLoadStart: () => setFileSearchError(null),
    onManualRootRefresh: () => setFileSearchRefreshRequest((prev) => prev + 1),
    onTreeEmptied: () => {
      setSearchResultNodes([])
      setFileSearchError(null)
    },
  })
  const { blockTreeAutoLoad, ensureTreePathLoaded, loadTree, topLevelDirectorySet, tree } = explorer

  useEffect(() => {
    const { lineTarget, searchQuery } = parseFileSearchLineTarget(fileSearchQuery)
    const normalizedQuery = searchQuery
    if (!normalizedQuery) {
      setIsSearchingFiles(false)
      setFileSearchError(null)
      setSearchResultNodes([])
      return
    }

    if (tree.autoLoadBlocked) {
      setIsSearchingFiles(false)
      setFileSearchError(null)
      setSearchResultNodes([])
      return
    }

    const requestSeq = searchRequestSeqRef.current + 1
    searchRequestSeqRef.current = requestSeq
    setIsSearchingFiles(true)
    setFileSearchError(null)

    void window.electronAPI
      .searchProjectFiles(projectPath, normalizedQuery)
      .then((result) => {
        if (searchRequestSeqRef.current !== requestSeq) return
        setSearchResultNodes(result)
      })
      .catch((error) => {
        if (searchRequestSeqRef.current !== requestSeq) return
        setSearchResultNodes([])
        setFileSearchError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (searchRequestSeqRef.current !== requestSeq) return
        setIsSearchingFiles(false)
      })
  }, [fileSearchQuery, fileSearchRefreshRequest, projectPath])

  useEffect(() => {
    if (!activeRelativePath) return
    if (treeAutoLoadPaused) return
    if (tree.autoLoadBlocked) return
    if (tree.isRefreshingRoot) return
    void ensureTreePathLoaded(activeRelativePath)
  }, [activeRelativePath, ensureTreePathLoaded, tree.autoLoadBlocked, tree.isRefreshingRoot, treeAutoLoadPaused])

  const contentSearchScopeGlobs = useMemo(() => parseContentSearchScopeGlobs(contentSearchScopeInput), [contentSearchScopeInput])

  useEffect(() => {
    const normalizedQuery = contentSearchQuery.trim()
    if (!normalizedQuery) {
      setIsSearchingContent(false)
      setContentSearchError(null)
      setContentSearchResult({
        files: [],
        totalMatches: 0,
        limited: false,
      })
      return
    }

    const requestSeq = contentSearchRequestSeqRef.current + 1
    contentSearchRequestSeqRef.current = requestSeq
    setIsSearchingContent(true)
    setContentSearchError(null)

    void window.electronAPI
      .searchProjectContent(projectPath, normalizedQuery, {
        caseSensitive: contentSearchCaseSensitive,
        includeGlobs: contentSearchScopeGlobs.length > 0 ? contentSearchScopeGlobs : undefined,
      })
      .then((result) => {
        if (contentSearchRequestSeqRef.current !== requestSeq) return
        setContentSearchResult(result)
      })
      .catch((error) => {
        if (contentSearchRequestSeqRef.current !== requestSeq) return
        setContentSearchResult({
          files: [],
          totalMatches: 0,
          limited: false,
        })
        setContentSearchError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (contentSearchRequestSeqRef.current !== requestSeq) return
        setIsSearchingContent(false)
      })
  }, [contentSearchCaseSensitive, contentSearchQuery, contentSearchScopeGlobs, projectPath])

  const contentSearchScopePresets = useMemo<ContentSearchScopePreset[]>(() => {
    const presets: ContentSearchScopePreset[] = [
      {
        id: 'all',
        label: 'All',
        hint: 'entire project',
        scopeInput: '',
        title: 'Search the whole project',
      },
    ]

    for (const candidate of CONTENT_SEARCH_ROOT_SCOPE_CANDIDATES) {
      if (!topLevelDirectorySet.has(candidate)) continue
      presets.push({
        id: `dir:${candidate}`,
        label: CONTENT_SEARCH_ROOT_SCOPE_LABELS[candidate] ?? candidate,
        hint: `${candidate}/`,
        scopeInput: `${candidate}/`,
        title: `Search inside ${candidate}/`,
      })
    }

    const activeDirectory = directoryFromRelativePath(activeRelativePath)
    if (activeDirectory && !presets.some((preset) => preset.scopeInput === `${activeDirectory}/`)) {
      presets.push({
        id: 'current-dir',
        label: 'This dir',
        hint: `${activeDirectory}/`,
        scopeInput: `${activeDirectory}/`,
        title: `Search inside ${activeDirectory}/`,
      })
    }

    const activeExtension = extensionFromRelativePath(activeRelativePath)
    if (activeExtension) {
      presets.push({
        id: 'same-type',
        label: `.${activeExtension}`,
        hint: `*.${activeExtension}`,
        scopeInput: activeExtension,
        title: `Search ${activeExtension.toUpperCase()} files`,
      })
    }

    return presets.slice(0, 7)
  }, [activeRelativePath, topLevelDirectorySet])

  const activeContentSearchScopeKey = useMemo(() => contentSearchScopeKey(contentSearchScopeInput), [contentSearchScopeInput])

  const contentSearchScopeSummary = useMemo(() => (contentSearchScopeGlobs.length > 0 ? contentSearchScopeGlobs.join(' · ') : 'All files'), [contentSearchScopeGlobs])

  const activeContentSearchScopeLabel = useMemo(() => {
    const activePreset = contentSearchScopePresets.find((preset) => contentSearchScopeKey(preset.scopeInput) === activeContentSearchScopeKey)
    if (activePreset) return activePreset.label
    if (contentSearchScopeGlobs.length === 1) return contentSearchScopeGlobs[0]
    return `${contentSearchScopeGlobs.length} globs`
  }, [activeContentSearchScopeKey, contentSearchScopeGlobs, contentSearchScopePresets])

  const hasContentSearchQuery = contentSearchQuery.trim().length > 0
  const hasContentSearchScope = contentSearchScopeGlobs.length > 0
  const showContentSearchSummary = hasContentSearchQuery && !isSearchingContent && !contentSearchError
  const hasSearchQuery = fileSearchQuery.trim().length > 0
  const treeNodesForView = hasSearchQuery ? searchResultNodes : tree.nodes
  const fileSearchLineTarget = useMemo(() => parseFileSearchLineTarget(fileSearchQuery).lineTarget, [fileSearchQuery])

  // 自动加载决策（代码页专属）：树空闲时问主进程该不该整树扫描，超限则 block 并展示提示态。
  useEffect(() => {
    if (treeAutoLoadPaused) return
    if (activePane !== 'code') return
    if (tree.status !== 'idle') return
    if (tree.autoLoadBlocked) return

    void window.electronAPI
      .getProjectFileAutoLoadDecision(projectPath)
      .then((decision) => {
        if (!decision.shouldAutoLoad) {
          blockTreeAutoLoad(decision.fileCountSample, decision.limit)
          return
        }
        void loadTree()
      })
      .catch(() => {
        void loadTree()
      })
  }, [activePane, blockTreeAutoLoad, loadTree, projectPath, tree.autoLoadBlocked, tree.status, treeAutoLoadPaused])

  return {
    activeContentSearchScopeKey,
    activeContentSearchScopeLabel,
    contentSearchCaseSensitive,
    contentSearchError,
    contentSearchQuery,
    contentSearchResult,
    contentSearchScopeGlobs,
    contentSearchScopePresets,
    contentSearchScopeSummary,
    ensureTreePathLoaded,
    excludedPathKinds: explorer.excludedPathKinds,
    expandedDirectories: explorer.expandedDirectories,
    fileSearchError,
    fileSearchLineTarget,
    fileSearchQuery,
    hasContentSearchQuery,
    hasContentSearchScope,
    hasSearchQuery,
    isContentSearchAdvancedOpen,
    isSearchingContent,
    isSearchingFiles,
    loadTree,
    markFilePathKnown: explorer.markFilePathKnown,
    refreshRootIfStale: explorer.refreshRootIfStale,
    setContentSearchCaseSensitive,
    setContentSearchQuery,
    setExpandedDirectories: explorer.setExpandedDirectories,
    setFileSearchQuery,
    setIsContentSearchAdvancedOpen,
    showContentSearchSummary,
    toggleDirectory: explorer.toggleDirectory,
    tree,
    treeNodesForView,
  }
}
