import { memo } from 'react'
import { type FolderFilesFocusRequest, FolderFilesPanel } from '../../components/project-files/FolderFilesPanel'
import { AgentPreviewFontMenu } from './AgentPreviewFontMenu'
import { useAgentPreviewFont } from './agentPreviewFont'

type AgentWorkspaceFilesRailProps = {
  projectId: string
  projectPath: string
  /** 外部聚焦请求：文件=直接打开预览；文件夹=树内展开并定位高亮（token 单调递增）。 */
  focusRequest?: AgentWorkspaceFilesFocusRequest | null
  /** 请求被消费后通知页面清空，避免切换 tab/重挂载时重放。 */
  onFocusConsumed?: (token: number) => void
}

export type AgentWorkspaceFilesFocusRequest = FolderFilesFocusRequest

const EMPTY_RELATIVE_PATHS: readonly string[] = []
const NOOP_FOCUS_CONSUMED = () => undefined

/**
 * 右 rail「工作区文件」：筛选框 + 文件树 + 只读预览（drill-in）。
 * 树与预览组合抽到 FolderFilesPanel 与 Code 页工作区文件夹面板共用；本组件只保留 Agent 专属的预览字号偏好。
 */
export const AgentWorkspaceFilesRail = memo(function AgentWorkspaceFilesRail({ projectId, projectPath, focusRequest = null, onFocusConsumed }: AgentWorkspaceFilesRailProps) {
  // 预览字号是页面级偏好（localStorage）：右键预览内容区弹卡片，Markdown 正文与源码分开存。
  const previewFontControls = useAgentPreviewFont()

  return (
    <>
      <FolderFilesPanel
        projectId={projectId}
        projectPath={projectPath}
        relativePaths={EMPTY_RELATIVE_PATHS}
        showPreviewTreePicker
        historyNavigation={false}
        focusRequest={focusRequest}
        onFocusConsumed={onFocusConsumed ?? NOOP_FOCUS_CONSUMED}
        previewFont={previewFontControls.previewFont}
        onPreviewContextMenuCapture={previewFontControls.handleContextMenuCapture}
        onRevealFolder={(relativePath) => {
          void window.electronAPI.revealProjectFileInFileManager(projectPath, relativePath)
        }}
        onOpenInCodePage={(relativePath) => {
          void window.electronAPI.openProjectFilePath(projectPath, relativePath)
        }}
      />

      {previewFontControls.menu ? (
        <AgentPreviewFontMenu
          x={previewFontControls.menu.x}
          y={previewFontControls.menu.y}
          showMarkdown={previewFontControls.menu.showMarkdown}
          scrollRoot={previewFontControls.menu.scrollRoot}
          markdownSize={previewFontControls.steps.markdownSize}
          sourceSize={previewFontControls.steps.sourceSize}
          onMarkdownStep={previewFontControls.steps.onMarkdownStep}
          onSourceStep={previewFontControls.steps.onSourceStep}
          onClose={previewFontControls.closeMenu}
        />
      ) : null}
    </>
  )
})
