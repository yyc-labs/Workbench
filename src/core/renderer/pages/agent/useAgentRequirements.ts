import { useEffect } from 'react'
import { useAppStore } from '../../stores/appStore'

/** 需求 rail 的公共数据链：项目页与全局页都按当前项目拉列表，并在文件被外部写入后刷新。 */
export function useAgentRequirements(projectId: string | null) {
  const loadProjectRequirements = useAppStore((state) => state.loadProjectRequirements)

  useEffect(() => {
    if (!projectId) return
    void loadProjectRequirements(projectId)
  }, [loadProjectRequirements, projectId])

  useEffect(() => {
    if (!projectId) return
    return window.electronAPI.onRequirementFilesChanged((payload) => {
      if (payload.projectId !== projectId) return
      void loadProjectRequirements(projectId)
    })
  }, [loadProjectRequirements, projectId])
}
