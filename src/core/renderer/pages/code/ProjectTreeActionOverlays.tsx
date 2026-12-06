import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useI18n } from '../../i18n'
import { CodeTreeContextMenu } from './CodeTreeContextMenu'
import { FolderFileSearchPopover } from './FolderFileSearchPopover'
import type { useCodeTreePathActions } from './useCodeTreePathActions'

type TreePathActions = ReturnType<typeof useCodeTreePathActions>

type ProjectTreeActionOverlaysProps = {
  projectPath: string
  /** useCodeTreePathActions 的返回值：浮层只消费其搜索弹层/脚本确认状态与回调。 */
  actions: TreePathActions
  /** 「搜索文件夹」结果点击：在树内展开并定位该目录。 */
  onRevealDirectory: (relativePath: string) => void
  /** 「按名称查找文件」结果点击：打开该文件（复用页一般为预览/编辑器）。 */
  onOpenFileFromSearch: (relativePath: string) => void
}

/**
 * 代码页文件树动作层的复用浮层：文件夹内搜索弹层、弹层结果右键菜单、脚本执行二次确认。
 * 供 rail「工作区文件」与需求页文件树等复用页与代码页保持一致的右键能力。
 */
export function ProjectTreeActionOverlays({ projectPath, actions, onRevealDirectory, onOpenFileFromSearch }: ProjectTreeActionOverlaysProps) {
  const { t } = useI18n()
  const searchMenuPayload = actions.folderSearchContextMenuPayload
  return (
    <>
      {actions.folderSearchTarget ? (
        <FolderFileSearchPopover
          x={actions.folderSearchTarget.payload.x}
          y={actions.folderSearchTarget.payload.y}
          folderRelativePath={actions.folderSearchTarget.payload.relativePath}
          folderName={actions.folderSearchTarget.payload.nodeName}
          projectPath={projectPath}
          searchKind={actions.folderSearchTarget.searchKind}
          onSelectResult={(node) => {
            if (node.kind === 'directory') onRevealDirectory(node.relativePath)
            else onOpenFileFromSearch(node.relativePath)
          }}
          onContextMenu={actions.handleFolderSearchContextMenu}
          onClose={actions.closeFolderFileSearch}
        />
      ) : null}
      {searchMenuPayload ? (
        <CodeTreeContextMenu
          x={searchMenuPayload.x}
          y={searchMenuPayload.y}
          relativePath={searchMenuPayload.relativePath}
          nodeName={searchMenuPayload.nodeName}
          nodeKind={searchMenuPayload.nodeKind}
          onOpenFolder={() => actions.handleOpenTreeNodeFolder(searchMenuPayload.relativePath, searchMenuPayload.nodeKind)}
          onOpenTerminal={() => actions.handleOpenTreeNodeTerminal(searchMenuPayload.relativePath, searchMenuPayload.nodeKind)}
          onOpenTerminalEmbedded={() => actions.handleOpenTreeNodeEmbeddedTerminal(searchMenuPayload.relativePath, searchMenuPayload.nodeKind)}
          onCopyName={() => actions.handleCopyTreeNodeName(searchMenuPayload.nodeName)}
          onCopyRelativePath={() => actions.handleCopyTreeNodeRelativePath(searchMenuPayload.relativePath)}
          onCopyAbsolutePath={() => actions.handleCopyTreeNodeAbsolutePath(searchMenuPayload.relativePath)}
          onCopyRelativePathWithoutSlashes={() => actions.handleCopyTreeNodeRelativePathWithoutSlashes(searchMenuPayload.relativePath)}
          onCopyFileToClipboard={() => void actions.handleCopyTreeNodeToClipboard(searchMenuPayload.relativePath)}
          onZipFolder={(zipName) => actions.handleZipTreeNode(searchMenuPayload.relativePath, searchMenuPayload.nodeName, zipName)}
          onCopyZipToClipboard={() => actions.handleCopyTreeNodeZipToClipboard(searchMenuPayload.relativePath, searchMenuPayload.nodeName)}
          onRunScriptInSystemTerminal={() => actions.handleExecuteScriptInSystemTerminal(searchMenuPayload.relativePath, searchMenuPayload.nodeKind)}
          onRunScriptInEmbeddedTerminal={() => actions.handleExecuteScriptInEmbeddedTerminal(searchMenuPayload.relativePath, searchMenuPayload.nodeKind)}
          resolveRunnableScript={actions.resolveTreeNodeRunnableScript}
          onClose={actions.closeFolderSearchContextMenu}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(actions.pendingScriptConfirm)}
        onClose={actions.closePendingScriptConfirm}
        onConfirm={() => {
          void actions.confirmPendingScript()
        }}
        ariaLabel={t('codeFileTree.scriptConfirmTitle')}
        title={t('codeFileTree.scriptConfirmTitle')}
        description={t('codeFileTree.scriptConfirmDescription')}
        confirmLabel={t('codeFileTree.sectionRun')}
        busy={actions.isScriptConfirmBusy}
        widthClassName="max-w-[420px]"
      />
    </>
  )
}
