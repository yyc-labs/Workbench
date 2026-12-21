import { Maximize2, RefreshCw, X } from 'lucide-react'
import { memo, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Layers } from 'lucide-react'
import type { ProjectFileNodeKind } from '../../../shared/types'
import { useI18n } from '../../i18n'
import { CodeFileTree } from './CodeFileTree'
import { CodeFileTreeSkeleton } from './CodeFileTreeSkeleton'
import type { CodeTreeContextMenuPayload } from './CodeTreeContextMenu'
import type { CodeTreeContextMenuSnapshot } from './code.treeSelection'
import type { FileSearchLineTarget, FileTreeState } from './code.types'
import type { WorkingSet } from './code.workingSets.model'
import { WorkingSetQuickCard } from './WorkingSetQuickCard'

const CARD_WIDTH = 320
const CARD_MAX_HEIGHT = 520
/** 卡片与折叠轨触发按钮之间的水平间隙 */
const CARD_GAP = 8
const VIEWPORT_PADDING = 12

type CodeFileTreeCardProps = {
  /** 折叠轨上的触发按钮：卡片按它的视口矩形贴右侧定位，窗口尺寸变化时重测。 */
  anchorElement: HTMLElement
  /** 折叠轨列宽：按钮在轨道里水平居中，用它从按钮中心反推出轨道右边缘，卡片才能贴着轨道而不是压上去。 */
  railWidth: number
  activeRelativePath: string | null
  /** 当前活动文件存在未保存修改（行尾圆点提示）。 */
  activeFileDirty?: boolean
  expandedDirectories: Set<string>
  /** 工作集显示范围（空 = 显示全部）；与侧栏文件树共享同一棵树、同一套展开状态。 */
  scopeEntries?: readonly string[]
  workingSets: WorkingSet[]
  activeWorkingSetId: string | null
  onToggleWorkingSet: (id: string) => void
  onManageWorkingSets: () => void
  projectPath: string
  selectionScopeKey: string
  tree: FileTreeState
  onClose: () => void
  /** 展开左侧文件树卡片（布局回归常态），由调用方顺带关闭本卡片。 */
  onExpandSidebar: () => void
  onReloadTree: () => void
  onSelectFile: (relativePath: string, lineTarget?: FileSearchLineTarget) => void
  onToggleDirectory: (relativePath: string) => void
  onLocateNodeFolder?: (relativePath: string) => void | Promise<void>
  onSearchFoldersInFolder?: (payload: CodeTreeContextMenuPayload) => void | Promise<void>
  /** 12：项目级排除右键项（未排除→排除该文件夹；全局排除→不被排除；override 放行→恢复全局排除；项目排除→取消项目排除）。 */
  onExcludeNodeFolder?: (relativePath: string, nodeName: string) => void | Promise<void>
  onIncludeNodeFolder?: (relativePath: string, nodeName: string) => void | Promise<void>
  onRemoveNodeProjectExclusion?: (relativePath: string, nodeName: string) => void | Promise<void>
  onRemoveNodeProjectInclusion?: (relativePath: string, nodeName: string) => void | Promise<void>
  onOpenNodeFolder: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onOpenNodeTerminal: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onOpenNodeTerminalEmbedded?: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onSearchInFolder?: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onCopyNodeName: (nodeName: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onCopyNodeRelativePath: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onCopyNodeAbsolutePath: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onCopyNodeRelativePathWithoutSlashes: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onCopyNodePathWithLineNumber?: (relativePath: string, lineNumber: number) => void | Promise<void>
  onCopyNodeToClipboard?: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onZipNodeFolder?: (relativePath: string, nodeName: string, zipName?: string) => void | Promise<void>
  onCopyNodeZipToClipboard?: (relativePath: string, nodeName: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onRunNodeScriptInSystemTerminal?: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onRunNodeScriptInEmbeddedTerminal?: (relativePath: string, nodeKind: ProjectFileNodeKind) => void | Promise<void>
  onResolveNodeRunnableScript?: (relativePath: string, nodeKind: ProjectFileNodeKind) => unknown
  onFindNodeFilesByName?: (payload: CodeTreeContextMenuPayload) => void
  onCopySelectedRelativePaths?: (snapshot: CodeTreeContextMenuSnapshot) => void | Promise<void>
  onCopySelectedAbsolutePaths?: (snapshot: CodeTreeContextMenuSnapshot) => void | Promise<void>
  onCopySelectedNames?: (snapshot: CodeTreeContextMenuSnapshot) => void | Promise<void>
  onCopySelectedFiles?: (snapshot: CodeTreeContextMenuSnapshot) => void | Promise<void>
  onCopySelectedZipToClipboard?: (snapshot: CodeTreeContextMenuSnapshot, zipName?: string) => void | Promise<void>
  displayLabelByPath?: ReadonlyMap<string, string>
  transcriptDirDisplayActionLabel?: string
  onTranscriptDirDisplayToggle?: () => void
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

interface CardActionButtonProps {
  label: string
  onClick: () => void
  disabled?: boolean
  children: ReactNode
}

function CardActionButton({ label, onClick, disabled = false, children }: CardActionButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:opacity-45"
    >
      {children}
    </button>
  )
}

/**
 * 折叠态文件树卡片：左侧栏折叠后由轨道按钮唤出，按触发按钮的视口矩形贴在右侧，
 * 树本体直接复用 CodeFileTree（与侧栏同源的渲染与右键/多选交互）。
 * 打开文件由调用方关闭卡片；Escape / 外部点击在此处理，触发按钮自身走 toggle。
 */
export const CodeFileTreeCard = memo(function CodeFileTreeCard({
  anchorElement,
  railWidth,
  activeRelativePath,
  activeFileDirty = false,
  expandedDirectories,
  scopeEntries,
  workingSets,
  activeWorkingSetId,
  onToggleWorkingSet,
  onManageWorkingSets,
  projectPath,
  selectionScopeKey,
  tree,
  onClose,
  onExpandSidebar,
  onReloadTree,
  onSelectFile,
  onToggleDirectory,
  onLocateNodeFolder,
  onSearchFoldersInFolder,
  onExcludeNodeFolder,
  onIncludeNodeFolder,
  onRemoveNodeProjectExclusion,
  onRemoveNodeProjectInclusion,
  onOpenNodeFolder,
  onOpenNodeTerminal,
  onOpenNodeTerminalEmbedded,
  onSearchInFolder,
  onCopyNodeName,
  onCopyNodeRelativePath,
  onCopyNodeAbsolutePath,
  onCopyNodeRelativePathWithoutSlashes,
  onCopyNodePathWithLineNumber,
  onCopyNodeToClipboard,
  onZipNodeFolder,
  onCopyNodeZipToClipboard,
  onRunNodeScriptInSystemTerminal,
  onRunNodeScriptInEmbeddedTerminal,
  onResolveNodeRunnableScript,
  onFindNodeFilesByName,
  onCopySelectedRelativePaths,
  onCopySelectedAbsolutePaths,
  onCopySelectedNames,
  onCopySelectedFiles,
  onCopySelectedZipToClipboard,
  displayLabelByPath,
  transcriptDirDisplayActionLabel,
  onTranscriptDirDisplayToggle,
}: CodeFileTreeCardProps) {
  const { t } = useI18n()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [anchorRect, setAnchorRect] = useState<DOMRect>(() => anchorElement.getBoundingClientRect())
  const isRefreshing = tree.status === 'loading' || tree.isRefreshingRoot

  useLayoutEffect(() => {
    const measure = () => setAnchorRect(anchorElement.getBoundingClientRect())
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [anchorElement])

  // 右键菜单（ContextCascader）打开期间忽略 Escape 与外部点击，菜单自身关闭时不连带关闭卡片。
  const isContextMenuActive = () => Boolean(document.querySelector('[data-context-cascader-overlay]'))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isContextMenuActive()) onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (cardRef.current?.contains(target)) return
      // 触发按钮自己负责 toggle 关闭，不能被外部点击先关一次。
      if (anchorElement.contains(target)) return
      if (target instanceof Element && target.closest('[data-context-cascader-overlay]')) return
      // 工作集快捷卡与右键菜单都是 portal 到 body 的浮层：点它们不应关闭整个文件树卡片。
      if (target instanceof Element && target.closest('[data-app-route-card-extension]')) return
      onClose()
    }
    // 延迟挂载：打开卡片的那次 pointerdown 尚未结束，避免「打开即关」。
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [anchorElement, onClose])

  const cardHeight = Math.min(CARD_MAX_HEIGHT, Math.max(0, window.innerHeight - VIEWPORT_PADDING * 2))
  const railRight = (anchorRect.left + anchorRect.right) / 2 + railWidth / 2
  const left = clamp(railRight + CARD_GAP, VIEWPORT_PADDING, window.innerWidth - CARD_WIDTH - VIEWPORT_PADDING)
  const top = clamp(anchorRect.top, VIEWPORT_PADDING, window.innerHeight - cardHeight - VIEWPORT_PADDING)

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={t('codeWorkspace.fileTreeCardTitle')}
      className="fixed z-[45] flex flex-col overflow-hidden rounded-[18px] border border-[color:var(--color-border)]/60 bg-[color:var(--color-popover)] shadow-[var(--shadow-popover)] backdrop-blur-md"
      style={{ left, top, width: CARD_WIDTH, height: cardHeight }}
    >
      <div className="flex min-h-8 items-center justify-between gap-2 pb-1 pl-3 pr-1.5">
        <span className="min-w-0 truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-[color:var(--color-muted-foreground)]">{t('codeWorkspace.fileTreeCardTitle')}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          <WorkingSetQuickCard sets={workingSets} activeId={activeWorkingSetId} onActivate={onToggleWorkingSet} onManage={onManageWorkingSets}>
            <CardActionButton label={t('codeWorkspace.workingSetsTitle')} onClick={() => undefined}>
              <Layers className={`h-3.5 w-3.5${activeWorkingSetId ? ' text-primary' : ''}`} />
            </CardActionButton>
          </WorkingSetQuickCard>
          <CardActionButton label={t('codeWorkspace.reloadFileTree')} onClick={onReloadTree} disabled={isRefreshing}>
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          </CardActionButton>
          <CardActionButton label={t('codeWorkspace.expandSidebar')} onClick={onExpandSidebar}>
            <Maximize2 className="h-3.5 w-3.5" />
          </CardActionButton>
          <CardActionButton label={t('common.close')} onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </CardActionButton>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col px-1 pb-1.5">
        {tree.autoLoadBlocked ? (
          <div className="code-panel-empty">
            <div className="code-large-project-empty-state">
              <div className="code-large-project-empty-title">{t('codeWorkspace.largeProjectManualLoadTitle')}</div>
              <div className="code-large-project-empty-copy">{t('codeWorkspace.largeProjectManualLoadHint')}</div>
              <div className="code-large-project-empty-meta">{t('codeWorkspace.largeProjectManualLoadCount', { count: tree.autoLoadFileCountSample || tree.autoLoadLimit })}</div>
              <button type="button" className="code-large-project-empty-action" onClick={onReloadTree}>
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{t('codeWorkspace.largeProjectManualLoadAction')}</span>
              </button>
            </div>
          </div>
        ) : tree.status === 'loading' || tree.status === 'idle' ? (
          <CodeFileTreeSkeleton label={t('codeWorkspace.loadingFiles')} />
        ) : tree.status === 'error' ? (
          <div className="code-panel-empty text-xs text-[color:var(--color-destructive)]">{tree.error ?? t('codeWorkspace.failedToLoadFileTree')}</div>
        ) : (
          <CodeFileTree
            nodes={tree.nodes}
            scopeEntries={scopeEntries}
            draggableNodes
            activeRelativePath={activeRelativePath}
            activeFileDirty={activeFileDirty}
            expandedDirectories={expandedDirectories}
            onToggleDirectory={onToggleDirectory}
            onSelectFile={onSelectFile}
            onLocateNodeFolder={onLocateNodeFolder}
            onSearchFoldersInFolder={onSearchFoldersInFolder}
            onExcludeNodeFolder={onExcludeNodeFolder}
            onIncludeNodeFolder={onIncludeNodeFolder}
            onRemoveNodeProjectExclusion={onRemoveNodeProjectExclusion}
            onRemoveNodeProjectInclusion={onRemoveNodeProjectInclusion}
            onOpenNodeFolder={onOpenNodeFolder}
            onOpenNodeTerminal={onOpenNodeTerminal}
            onOpenNodeTerminalEmbedded={onOpenNodeTerminalEmbedded}
            onSearchInFolder={onSearchInFolder}
            onCopyNodeName={onCopyNodeName}
            onCopyNodeRelativePath={onCopyNodeRelativePath}
            onCopyNodeAbsolutePath={onCopyNodeAbsolutePath}
            onCopyNodeRelativePathWithoutSlashes={onCopyNodeRelativePathWithoutSlashes}
            onCopyNodePathWithLineNumber={onCopyNodePathWithLineNumber}
            onCopyNodeToClipboard={onCopyNodeToClipboard}
            onZipNodeFolder={onZipNodeFolder}
            onCopyNodeZipToClipboard={onCopyNodeZipToClipboard}
            onRunNodeScriptInSystemTerminal={onRunNodeScriptInSystemTerminal}
            onRunNodeScriptInEmbeddedTerminal={onRunNodeScriptInEmbeddedTerminal}
            onResolveNodeRunnableScript={onResolveNodeRunnableScript}
            onFindNodeFilesByName={onFindNodeFilesByName}
            selectionScopeKey={selectionScopeKey}
            projectPath={projectPath}
            rememberScrollPosition
            onCopySelectedRelativePaths={onCopySelectedRelativePaths}
            onCopySelectedAbsolutePaths={onCopySelectedAbsolutePaths}
            onCopySelectedNames={onCopySelectedNames}
            onCopySelectedFiles={onCopySelectedFiles}
            onCopySelectedZipToClipboard={onCopySelectedZipToClipboard}
            displayLabelByPath={displayLabelByPath}
            transcriptDirDisplayActionLabel={transcriptDirDisplayActionLabel}
            onTranscriptDirDisplayToggle={onTranscriptDirDisplayToggle}
          />
        )}
      </div>
    </div>,
    document.body,
  )
})
