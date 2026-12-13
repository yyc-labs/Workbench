import { memo, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ProjectInfo } from '../../shared/types'
import { useProjectContextMenuProps } from '../hooks/useProjectContextMenuProps'
import { useProjectDocLinks } from '../pages/detail/useProjectDocLinks'
import { useAppStore } from '../stores/appStore'
import { CardContextMenu, type CardContextMenuInfo } from './CardContextMenu'

export type ProjectContextMenuProps = {
  project: ProjectInfo
  x: number
  y: number
  zIndex?: number
  onClose: () => void
  /** 任一菜单动作执行完后调用，宿主据此收起自己（抽屉收起抽屉、首页轨道只收菜单）。 */
  onActionComplete: () => void
  onEditMetadata: (projectId: string) => void
  /** 打开该项目的资料/链接管理；未传入时菜单不渲染对应入口。 */
  onManageLinks?: (projectId: string) => void
  /** 点击弹窗内非按钮区域时进入项目（等同点击卡片）；未传入时该区域保持无动作。 */
  onEnterProject?: (projectId: string) => void
  /** 右键「启动/停止」按钮时打开运行任务配置；弹窗由宿主层持有，避免菜单卸载带走弹窗。 */
  onOpenRunConfig: () => void
}

/**
 * 项目卡片的通用右键菜单：启动/停止、终端、AI 运行时、固定、页面直达、文件系统动作与文档链接。
 * 「全部项目」抽屉与首页最近项目轨道共用，只负责菜单本体，元信息/运行配置弹窗由宿主挂载。
 */
export const ProjectContextMenu = memo(function ProjectContextMenu({ project, x, y, zIndex, onClose, onActionComplete, onEditMetadata, onManageLinks, onEnterProject, onOpenRunConfig }: ProjectContextMenuProps) {
  const navigate = useNavigate()
  const updateLastOpened = useAppStore((s) => s.updateLastOpened)
  const { docMenuItems, docLinkTagOptions, defaultDocLink, handleOpenDocMenuItem } = useProjectDocLinks({ project })
  const { cardContextMenuProps } = useProjectContextMenuProps(project, { onActionComplete })

  const handleActionAndDismiss = useCallback(
    async (action: () => void | Promise<unknown>) => {
      await action()
      onActionComplete()
    },
    [onActionComplete],
  )

  const info: CardContextMenuInfo = {
    items: docMenuItems.map((item) => ({
      ...item,
      onOpen: () => handleActionAndDismiss(() => handleOpenDocMenuItem(item.linkId ?? '')),
    })),
    tagOptions: docLinkTagOptions,
    onOpenDefault: defaultDocLink ? () => handleActionAndDismiss(() => handleOpenDocMenuItem(defaultDocLink.id)) : undefined,
  }

  return (
    <CardContextMenu
      x={x}
      y={y}
      zIndex={zIndex}
      onClose={onClose}
      {...cardContextMenuProps}
      onEditMetadata={() => {
        onEditMetadata(project.id)
        onActionComplete()
      }}
      onManageLinks={
        onManageLinks
          ? () => {
              onManageLinks(project.id)
              onActionComplete()
            }
          : undefined
      }
      onOpenRunTasks={onOpenRunConfig}
      onOpenPane={(pane) => {
        updateLastOpened(project.id)
        navigate(`/project/${project.id}/${pane}`)
        onActionComplete()
      }}
      info={info}
      onEnterProject={onEnterProject ? () => onEnterProject(project.id) : undefined}
    />
  )
})
