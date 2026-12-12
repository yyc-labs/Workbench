import { NavLink } from 'react-router-dom'
import { useAppStore } from '../state/appStore'
import { ChatIcon, FileIcon, FolderIcon, ShieldIcon, UserIcon } from './icons'

export function TabBar() {
  const approvals = useAppStore((state) => state.approvals.length)
  const items = [
    { to: '/sessions', label: '会话', icon: ChatIcon },
    { to: '/projects', label: '项目', icon: FolderIcon },
    { to: '/files', label: '文件', icon: FileIcon },
    { to: '/approvals', label: '审批', icon: ShieldIcon, badge: approvals },
    { to: '/me', label: '我的', icon: UserIcon },
  ]
  return (
    <nav className="tabbar">
      {items.map((item) => {
        const Icon = item.icon
        return (
          <NavLink key={item.to} to={item.to} className={({ isActive }) => `tab${isActive ? ' active' : ''}`}>
            {item.badge ? <span className="badge">{item.badge}</span> : null}
            <Icon size={20} />
            <span>{item.label}</span>
          </NavLink>
        )
      })}
    </nav>
  )
}
