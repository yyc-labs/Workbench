import { useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatRelative } from '../lib/format'
import { useAppStore } from '../state/appStore'
import { CloseIcon, FileIcon } from './icons'

type RecentFilesSectionProps = {
  /** 只看某个项目的记录；不传就是跨项目合并（每条额外标出项目名）。 */
  projectId?: string
  /** 最多列几条，默认 6：项目页首屏不该被浏览痕迹占满。 */
  limit?: number
  label?: string
  /** 点击前先收掉自己所在的浮层（项目弹窗）。 */
  onBeforeOpen?: () => void
}

/** 路径拆成「文件名 + 所在目录」：目录只留最后一段，够定位又不撑爆一行。 */
function splitPath(path: string): { name: string; dir: string } {
  const index = path.lastIndexOf('/')
  if (index < 0) return { name: path, dir: '' }
  return { name: path.slice(index + 1), dir: path.slice(0, index) }
}

/**
 * 最近查看的文件（项目列表页与项目弹窗共用一份本机记录）。
 *
 * 只做三件事：列出最近打开过的文件、点一行回到文件页并当场打开预览、右侧「×」删掉这条痕迹。
 * 记录本身由文件页在打开预览时写入，组件这里不负责采集。
 */
export function RecentFilesSection({ projectId, limit = 6, label = '最近查看的文件', onBeforeOpen }: RecentFilesSectionProps) {
  const navigate = useNavigate()
  const recentFiles = useAppStore((state) => state.recentFiles)
  const projects = useAppStore((state) => state.projects)
  const projectsLoaded = useAppStore((state) => state.projectsLoaded)
  const actions = useAppStore((state) => state.actions)

  const items = useMemo(() => {
    const known = new Set(projects.map((project) => project.id))
    return (
      recentFiles
        .filter((item) => !projectId || item.projectId === projectId)
        // 项目已从电脑上删掉就不再列：否则点进去只能看到一个读不到的目录。
        // 项目列表还没拉到时（projectsLoaded 为 false）不做这个过滤。
        .filter((item) => !projectsLoaded || known.has(item.projectId))
        .sort((a, b) => b.viewedAt - a.viewedAt)
        .slice(0, limit)
    )
  }, [limit, projectId, projects, projectsLoaded, recentFiles])

  // 还没有任何浏览痕迹时整组不渲染：空标题只会占掉项目页首屏。
  if (items.length === 0) return null

  return (
    <div className="stack stack-tight">
      <div className="section-label" style={{ marginTop: 6 }}>
        <span className="sec-dot" />
        {label}
        <span className="sheet-group-count">{items.length}</span>
      </div>
      <div className="card list">
        {items.map((item) => {
          const { name, dir } = splitPath(item.path)
          const project = projects.find((candidate) => candidate.id === item.projectId)
          return (
            <div key={`${item.projectId}:${item.path}`} className="recent-file-row">
              <button
                type="button"
                className="recent-file-open"
                onClick={() => {
                  onBeforeOpen?.()
                  // 带上 path：文件页据此当场打开预览，不必让用户再顺目录点进去。
                  navigate(`/files/${item.projectId}?path=${encodeURIComponent(item.path)}`)
                }}
              >
                <span className="recent-file-icon">
                  <FileIcon size={16} />
                </span>
                <span className="recent-file-main">
                  <span className="recent-file-name">{name}</span>
                  <span className="recent-file-sub">
                    {projectId ? null : <span className="recent-file-project">{project?.name ?? '未知项目'}</span>}
                    {dir ? <span className="recent-file-dir">{dir}</span> : null}
                    <span className="recent-file-time">{formatRelative(item.viewedAt)}</span>
                  </span>
                </span>
              </button>
              <button type="button" className="recent-file-remove" aria-label={`从最近查看中移除 ${name}`} onClick={() => void actions.removeRecentFile(item.projectId, item.path)}>
                <CloseIcon size={13} />
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
