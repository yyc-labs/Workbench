import { useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { NoticeBanner, useNotice } from './components/NoticeBanner'
import { SystemBackGuard } from './components/SystemBackGuard'
import { TabBar } from './components/TabBar'
import { ApprovalsPage } from './pages/ApprovalsPage'
import { ChatPage } from './pages/ChatPage'
import { ConnectPage } from './pages/ConnectPage'
import { FilesPage } from './pages/FilesPage'
import { LocalDataPage } from './pages/LocalDataPage'
import { MePage } from './pages/MePage'
import { PairingPage } from './pages/PairingPage'
import { ProjectsPage } from './pages/ProjectsPage'
import { SessionsPage } from './pages/SessionsPage'
import { useAppStore } from './state/appStore'

/**
 * 提示浮层只在列表类页面出现；会话页由 ChatPage 内嵌到正文顶部。
 * 浮层原先贴在输入区上方 4px 处，正好压着「停止」按钮，误触会白取消一轮运行。
 */
function NoticeToast() {
  const { pathname } = useLocation()
  const { text, dismiss } = useNotice()
  if (!text || pathname.startsWith('/chat/')) return null
  return (
    <div className="notice-toast">
      <NoticeBanner text={text} onDismiss={dismiss} />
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
        <Route path="/files/:projectId" element={<FilesPage />} />
        <Route path="*" element={<Navigate to="/sessions" replace />} />
      </Routes>
      <NoticeToast />
      <SystemBackGuard />
    </>
  )
}
