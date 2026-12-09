import { useAppStore } from '../../stores/appStore'
import { RunTasksDialog } from './RunTasksDialog'

type ProjectRunTasksDialogProps = {
  /** 目标项目 id；null 表示不打开。 */
  projectId: string | null
  onClose: () => void
  /** Modal 层级，在高层级容器（如面板浮层）内打开时需要调高。 */
  baseZIndex?: number
}

/**
 * 右键项目卡片里「启动/停止项目」打开的运行任务管理弹窗。
 *
 * 右键瞬间卡片菜单就会关闭并卸载自己，所以弹窗必须由页面持有；页面通常只拿到窄项目目标
 * （id/path）或一个 id，这里按 id 从 store 回查完整项目字段（启动命令、工作目录）后再挂载弹窗，
 * 避免各页面重复写「查项目 + 挂弹窗」。
 */
export function ProjectRunTasksDialog({ projectId, onClose, baseZIndex }: ProjectRunTasksDialogProps) {
  const project = useAppStore((s) => (projectId ? s.projects.find((item) => item.id === projectId) : undefined))

  if (!projectId || !project) return null
  return <RunTasksDialog project={project} open baseZIndex={baseZIndex} onClose={onClose} />
}
