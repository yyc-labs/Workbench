import { useEffect } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { SystemBackGuard } from './components/SystemBackGuard'
import { TabBar } from './components/TabBar'
import { ApprovalsPage } from './pages/ApprovalsPage'
import { ChatPage } from './pages/ChatPage'
import { ConnectPage } from './pages/ConnectPage'
import { LocalDataPage } from './pages/LocalDataPage'
import { MePage } from './pages/MePage'
import { PairingPage } from './pages/PairingPage'
import { ProjectsPage } from './pages/ProjectsPage'
import { SessionsPage } from './pages/SessionsPage'
import { useAppStore } from './state/appStore'

const NOTICE_TEXT: Record<string, string> = {
  PERMISSION_DENIED: '当前设备缺少所需权限，请在电脑上调整。',
  HISTORY_TRUNCATED: '更早的消息需连接电脑查看。',
  EVENT_BUFFER_MISSED: '网络恢复后已重新拉取快照。',
  SNAPSHOT_PARTIAL: '已同步最近的部分会话，更早内容需连接电脑查看。',
  HOST_KEY_ROTATION_ANNOUNCED: '电脑公告了新密钥，将在宽限期后切换。',
  PULL_FAILED: '拉取会话失败，请检查与电脑的连接。',
  OFFLINE_PULL: '未连接电脑，无法拉取会话正文。',
  RESTORE_FAILED: '恢复会话失败，请稍后重试。',
}

function NoticeToast() {
  const notice = useAppStore((state) => state.notice)
  const dismiss = useAppStore((state) => state.actions.clearNotice)

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => dismiss(), 4000)
    return () => window.clearTimeout(timer)
  }, [dismiss, notice])

  if (!notice) return null
  return (
    <div className="notice-toast">
      <div className="banner info">
        <span className="notice-text">{NOTICE_TEXT[notice] ?? notice}</span>
        <button type="button" className="link" onClick={dismiss}>
          知道了
        </button>
      </div>
    </div>
  )
}

function HomeRedirect() {
  const link = useAppStore((state) => state.link)
  return <Navigate to={link ? '/sessions' : '/connect'} replace />
}

export default function App() {
  const initialized = useAppStore((state) => state.initialized)
  const init = useAppStore((state) => state.actions.init)

  useEffect(() => {
    void init()
  }, [init])

  if (!initialized) {
    return (
      <div className="screen" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <span className="spin" />
      </div>
    )
  }

  return (
    <>
      <Routes>
        <Route path="/" element={<HomeRedirect />} />
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/pairing" element={<PairingPage />} />
        <Route
          path="/sessions"
          element={
            <>
              <SessionsPage />
              <TabBar />
            </>
          }
        />
        <Route
          path="/projects"
          element={
            <>
              <ProjectsPage />
              <TabBar />
            </>
          }
        />
        <Route
          path="/approvals"
          element={
            <>
              <ApprovalsPage />
              <TabBar />
            </>
          }
        />
        <Route
          path="/me"
          element={
            <>
              <MePage />
              <TabBar />
            </>
          }
        />
        <Route path="/me/data" element={<LocalDataPage />} />
        <Route path="/chat/:projectId/:threadId" element={<ChatPage />} />
        <Route path="*" element={<Navigate to="/sessions" replace />} />
      </Routes>
      <NoticeToast />
      <SystemBackGuard />
    </>
  )
}
