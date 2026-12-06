import { useNavigate } from 'react-router-dom'
import type { ProjectInfo } from '../../../shared/types'
import { CardContextMenu } from '../../components/CardContextMenu'
import { useProjectContextMenuProps } from '../../hooks/useProjectContextMenuProps'
import { type ProjectPane } from '../../lib/projectPaneNavigation'

export type SessionProjectContextTarget = Pick<ProjectInfo, 'id' | 'path' | 'pinned' | 'aiRuntimeProfileId' | 'cli'>

/** 会话页 / Agent 页复用首页项目卡的右键菜单：状态 flag 与动作组装对齐 ProjectCard。 */
export function SessionProjectContextMenu({
  project,
  position,
  onClose,
  activePane = 'sessions',
  onOpenPane,
}: {
  project: SessionProjectContextTarget
  position: { x: number; y: number }
  onClose: () => void
  /** 当前所在面板：菜单里对应行高亮。 */
  activePane?: ProjectPane
  /** 自定义面板跳转；独立窗口等场景用它换到主窗口打开。默认站内 navigate。 */
  onOpenPane?: (pane: ProjectPane) => void
}) {
  const navigate = useNavigate()
  const { cardContextMenuProps } = useProjectContextMenuProps(project)

  return (
    <CardContextMenu
      x={position.x}
      y={position.y}
      onClose={onClose}
      {...cardContextMenuProps}
      activePane={activePane}
      onOpenPane={(nextPane) => {
        if (nextPane === activePane) return
        if (onOpenPane) {
          onOpenPane(nextPane)
          return
        }
        navigate(`/project/${project.id}/${nextPane}`)
      }}
    />
  )
}
