import { useEffect } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { NoticeToast } from './components/NoticeToast'
import { OpenWithBridge } from './components/OpenWithBridge'
import { SystemBackGuard } from './components/SystemBackGuard'
import { TabBar } from './components/TabBar'
import { ApprovalsPage } from './pages/ApprovalsPage'
import { ConnectPage } from './pages/ConnectPage'
import { FileCenterPage } from './pages/FileCenterPage'
import { FilesPage } from './pages/FilesPage'
import { LocalDataPage } from './pages/LocalDataPage'
import { MePage } from './pages/MePage'
import { PairingPage } from './pages/PairingPage'
import { ProjectsPage } from './pages/ProjectsPage'
import { RuntimeSessionPage } from './pages/RuntimeSessionPage'
import { RuntimeSessionsPage } from './pages/RuntimeSessionsPage'
import { useAppStore } from './state/appStore'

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
              <RuntimeSessionsPage />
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
        <Route path="/session/:ref" element={<RuntimeSessionPage />} />
        {/* 旧链接兼容：/chat 与 /cli 都反查到统一会话；会话目录没有时展示查找中。 */}
        <Route path="/chat/:projectId/:threadId" element={<RuntimeSessionPage />} />
        <Route path="/cli" element={<Navigate to="/sessions" replace />} />
        <Route path="/cli/:sessionId" element={<RuntimeSessionPage />} />
        <Route
          path="/files"
          element={
            <>
              <FileCenterPage />
              <TabBar />
            </>
          }
        />
        <Route path="/files/:projectId" element={<FilesPage />} />
        <Route path="*" element={<Navigate to="/sessions" replace />} />
      </Routes>
      <NoticeToast />
      <OpenWithBridge />
      <SystemBackGuard />
    </>
  )
}
