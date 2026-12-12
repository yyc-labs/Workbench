import { type MouseEvent, type ReactNode, useEffect, useState } from 'react'
import type { ProjectPanePreload, ProjectPaneTab } from './ProjectPaneTabs'
import { ProjectRouteHeader } from './ProjectRouteHeader'

const PROJECT_HEADER_COLLAPSED_STORAGE_KEY = 'app:project-header-collapsed'

function readProjectHeaderCollapsed(): boolean {
  try {
    return localStorage.getItem(PROJECT_HEADER_COLLAPSED_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * Collapsible project-header state, persisted to localStorage and toggled by
 * the `app:toggle-project-header` event (mouse gesture host). The header is now
 * merged into the app window chrome, so nothing renders a collapsed variant;
 * the state is kept so a compact mode can be reintroduced without re-plumbing.
 */
export function useProjectHeaderCollapsed(): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsed] = useState<boolean>(() => readProjectHeaderCollapsed())

  useEffect(() => {
    try {
      localStorage.setItem(PROJECT_HEADER_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
    } catch {
      // ignore storage errors
    }
  }, [collapsed])

  useEffect(() => {
    const onToggleProjectHeader = () => {
      setCollapsed((prev) => !prev)
    }
    window.addEventListener('app:toggle-project-header', onToggleProjectHeader as EventListener)
    return () => {
      window.removeEventListener('app:toggle-project-header', onToggleProjectHeader as EventListener)
    }
  }, [])

  return [collapsed, setCollapsed]
}

interface ProjectPageShellProps {
  title: string
  /** 标题悬浮提示：项目绝对路径。 */
  titleTooltip?: string
  /** Badge rendered as a sibling of the title (e.g. run status). */
  titleBadge?: ReactNode
  onBack: () => void
  activePane: ProjectPaneTab
  onPreloadPane?: ProjectPanePreload
  onSelectPane: (pane: ProjectPaneTab) => void
  /** Page-specific actions rendered into the project drop-down card. */
  actions?: ReactNode
  /** Retained for the latent compact-header mode; no longer changes layout. */
  projectHeaderCollapsed?: boolean
  onProjectHeaderCollapsedChange?: (collapsed: boolean) => void
  /** Class for the inner content container (width/layout differs per page). */
  contentClassName?: string
  /** 全出血页面：去掉内容区默认内边距，由页面自行接管顶部工具行。 */
  bleed?: boolean
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  children: ReactNode
}

/**
 * Shared project-page content shell. The project header itself is rendered by
 * ProjectRouteHeader into the app window chrome (see AppHeaderSlotTarget), so
 * this shell only lays out page content below the chrome.
 */
export function ProjectPageShell({ title, titleTooltip, titleBadge, onBack, activePane, onPreloadPane, onSelectPane, actions, contentClassName, bleed = false, onContextMenu, children }: ProjectPageShellProps) {
  return (
    <div className="relative flex h-full flex-col" onContextMenu={onContextMenu}>
      <ProjectRouteHeader title={title} titleTooltip={titleTooltip} titleBadge={titleBadge} onBack={onBack} activePane={activePane} onPreloadPane={onPreloadPane} onSelectPane={onSelectPane} actions={actions} />

      <div className={bleed ? 'min-h-0 flex-1' : 'min-h-0 flex-1 px-6 pb-6 pt-3 sm:px-8'}>
        <div className={contentClassName}>{children}</div>
      </div>
    </div>
  )
}
