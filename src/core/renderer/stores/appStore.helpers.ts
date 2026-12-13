import { projectIdFromPath } from '../../shared/rules'
import type { ProjectAccentKey, ProjectFolder, ProjectInfo, ProjectTag, RemovedProjectSnapshot, RunStartupMode } from '../../shared/types'
import { collectUrlsFromText as collectUrlsFromTextShared } from '../../shared/urlExtract'

const MAX_TERMINAL_OUTPUT_CHARS = 120_000
const PROCESS_URLS_STORAGE_KEY = 'launcher:process-urls:v1'

export const initialThemeMode = (document.documentElement.getAttribute('data-theme-mode') as 'system' | 'light' | 'dark' | null) ?? 'system'

export function trimTerminalBuffer(text: string): string {
  if (text.length <= MAX_TERMINAL_OUTPUT_CHARS) return text
  return text.slice(text.length - MAX_TERMINAL_OUTPUT_CHARS)
}

export function collectUrlsFromText(text: string): string[] {
  return collectUrlsFromTextShared(text)
}

function normalizeProcessUrls(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== 'object') return {}
  const result: Record<string, string[]> = {}
  for (const [key, urls] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(urls)) continue
    const normalized = urls.filter((item): item is string => typeof item === 'string').filter(Boolean)
    if (normalized.length > 0) result[key] = [...new Set(normalized)]
  }
  return result
}

export function loadPersistedProcessUrls(): Record<string, string[]> {
  try {
    const raw = localStorage.getItem(PROCESS_URLS_STORAGE_KEY)
    if (!raw) return {}
    return normalizeProcessUrls(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function persistProcessUrls(urls: Record<string, string[]>): void {
  try {
    localStorage.setItem(PROCESS_URLS_STORAGE_KEY, JSON.stringify(urls))
  } catch {
    // ignore persistence failures
  }
}

function fallbackProjectName(dirPath: string): string {
  const normalized = dirPath.replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]/)
  return parts[parts.length - 1] || dirPath
}

export function createEntityId(prefix: 'folder' | 'tag'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function createFallbackProject(dirPath: string): ProjectInfo {
  return {
    id: projectIdFromPath(dirPath),
    path: dirPath,
    name: fallbackProjectName(dirPath),
    type: 'unknown',
    command: 'echo Please set project command first',
    docLinks: [],
  }
}

export function toSavedProjects(projects: ProjectInfo[]): Array<{
  path: string
  customName?: string
  customType?: string
  color?: ProjectAccentKey
  customCommand?: string
  runWorkingDirectory?: string
  runStartupMode?: RunStartupMode
  pinned?: boolean
  lastOpened?: number
  cli?: 'claude' | 'codex' | 'codebuddy'
  aiRuntimeProfileId?: string
  docLinks: ProjectInfo['docLinks']
  sharedDocLinkGroupIds?: string[]
  folderId?: string
  tagIds: string[]
  lastCodeFile?: string
  codeFileDrawerState?: ProjectInfo['codeFileDrawerState']
  codeSession?: ProjectInfo['codeSession']
  codeFileExclusions?: ProjectInfo['codeFileExclusions']
  terminalDock?: ProjectInfo['terminalDock']
  quickFolders?: ProjectInfo['quickFolders']
}> {
  return projects.map((p) => ({
    path: p.path,
    customName: p.customName,
    customType: p.customType,
    color: p.color,
    customCommand: p.customCommand,
    runWorkingDirectory: p.runWorkingDirectory,
    runStartupMode: p.runStartupMode,
    pinned: p.pinned,
    lastOpened: p.lastOpened,
    cli: p.cli,
    aiRuntimeProfileId: p.aiRuntimeProfileId,
    docLinks: p.docLinks ?? [],
    sharedDocLinkGroupIds: p.sharedDocLinkGroupIds,
    folderId: p.folderId,
    tagIds: p.tagIds ?? [],
    lastCodeFile: p.lastCodeFile,
    codeFileDrawerState: p.codeFileDrawerState,
    codeSession: p.codeSession,
    codeFileExclusions: p.codeFileExclusions,
    terminalDock: p.terminalDock,
    quickFolders: p.quickFolders,
  }))
}

export function toRemovedProjectSnapshot(project: ProjectInfo): RemovedProjectSnapshot {
  return {
    path: project.path,
    customName: project.customName,
    customType: project.customType,
    color: project.color,
    customCommand: project.customCommand,
    runWorkingDirectory: project.runWorkingDirectory,
    runStartupMode: project.runStartupMode,
    pinned: project.pinned,
    lastOpened: project.lastOpened,
    cli: project.cli,
    aiRuntimeProfileId: project.aiRuntimeProfileId,
    docLinks: project.docLinks ?? [],
    folderId: project.folderId,
    tagIds: project.tagIds ?? [],
    lastCodeFile: project.lastCodeFile,
    codeFileDrawerState: project.codeFileDrawerState,
    codeSession: project.codeSession,
    codeFileExclusions: project.codeFileExclusions,
    terminalDock: project.terminalDock,
    quickFolders: project.quickFolders,
    removedAt: Date.now(),
  }
}

export function applySavedProjectSnapshot(
  project: ProjectInfo,
  saved: {
    customName?: string
    customType?: string
    color?: ProjectAccentKey
    customCommand?: string
    runWorkingDirectory?: string
    runStartupMode?: RunStartupMode
    pinned?: boolean
    lastOpened?: number
    cli?: 'claude' | 'codex' | 'codebuddy'
    aiRuntimeProfileId?: string
    docLinks?: ProjectInfo['docLinks']
    sharedDocLinkGroupIds?: string[]
    folderId?: string
    tagIds?: string[]
    lastCodeFile?: string
    codeFileDrawerState?: ProjectInfo['codeFileDrawerState']
    codeSession?: ProjectInfo['codeSession']
    codeFileExclusions?: ProjectInfo['codeFileExclusions']
    terminalDock?: ProjectInfo['terminalDock']
    quickFolders?: ProjectInfo['quickFolders']
  },
): ProjectInfo {
  const hasSavedField = <K extends keyof typeof saved>(key: K): boolean => Object.hasOwn(saved, key)

  if (hasSavedField('customCommand')) project.customCommand = saved.customCommand
  if (hasSavedField('runWorkingDirectory')) project.runWorkingDirectory = saved.runWorkingDirectory
  if (hasSavedField('runStartupMode')) project.runStartupMode = saved.runStartupMode
  if (hasSavedField('customName')) project.customName = saved.customName?.trim()
  if (hasSavedField('customType')) project.customType = saved.customType?.trim()
  if (hasSavedField('color')) project.color = saved.color
  if (hasSavedField('pinned')) project.pinned = saved.pinned
  if (hasSavedField('lastOpened')) project.lastOpened = saved.lastOpened
  if (hasSavedField('cli')) project.cli = saved.cli
  if (hasSavedField('aiRuntimeProfileId')) project.aiRuntimeProfileId = saved.aiRuntimeProfileId
  if (hasSavedField('docLinks')) project.docLinks = saved.docLinks ?? []
  if (hasSavedField('sharedDocLinkGroupIds')) project.sharedDocLinkGroupIds = saved.sharedDocLinkGroupIds ? [...saved.sharedDocLinkGroupIds] : undefined
  if (hasSavedField('folderId')) project.folderId = saved.folderId
  if (hasSavedField('tagIds')) project.tagIds = saved.tagIds ?? []
  if (hasSavedField('lastCodeFile')) project.lastCodeFile = saved.lastCodeFile
  if (hasSavedField('codeFileDrawerState')) project.codeFileDrawerState = saved.codeFileDrawerState
  if (hasSavedField('codeSession')) project.codeSession = saved.codeSession
  if (hasSavedField('codeFileExclusions')) project.codeFileExclusions = saved.codeFileExclusions
  if (hasSavedField('terminalDock')) project.terminalDock = saved.terminalDock
  if (hasSavedField('quickFolders')) project.quickFolders = saved.quickFolders
  return project
}

declare global {
  // eslint-disable-next-line no-var
  var __workbenchWorkspaceHydrated__: boolean | undefined
}

let workspaceHydrationSource: (() => boolean) | null = null

/**
 * 绑定 store 实例的水合状态来源（appStore.ts 创建 store 后调用）。
 * 不能只靠 globalThis 标记判断：热更新会重建 store 并把内存状态归零，
 * 但挂在 globalThis 上的标记继续存活，曾因此用空项目列表覆盖磁盘配置。
 */
export function bindWorkspaceHydrationSource(source: (() => boolean) | null): void {
  workspaceHydrationSource = source
}

/**
 * 工作区是否已完成水合（initApp / loadConfig 至少跑完一次）。
 * 水合前内存 projects 是空数组；此时任何 persistWorkspace 都会用空列表覆盖磁盘上的
 * 完整项目配置，必须跳过。已绑定 store 源时以 store 状态为准；测试直接加载本模块时回落 globalThis。
 */
export function markWorkspaceHydrated(): void {
  globalThis.__workbenchWorkspaceHydrated__ = true
}

function isWorkspaceHydrated(): boolean {
  if (workspaceHydrationSource) return workspaceHydrationSource()
  return globalThis.__workbenchWorkspaceHydrated__ === true
}

export async function persistWorkspace(projects: ProjectInfo[], folders: ProjectFolder[], tags: ProjectTag[], removedProjects?: RemovedProjectSnapshot[]): Promise<void> {
  if (!isWorkspaceHydrated()) {
    console.warn('[persistWorkspace] skipped: workspace not hydrated yet; refuse to overwrite saved projects with an uninitialized store')
    return
  }
  const payload: Record<string, unknown> = {
    projects: toSavedProjects(projects),
    folders,
    tags,
  }
  if (removedProjects) {
    payload.removedProjects = removedProjects
  }
  await window.electronAPI.setConfig(payload)
}
