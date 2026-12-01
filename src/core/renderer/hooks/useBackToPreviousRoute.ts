import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppStore } from '../stores/appStore'

/**
 * 页面级返回按钮：优先返回路由历史栈的上一个页面；没有可退的历史（如独立 AppView 窗口
 * 直接打开某页面）时退回 fallback，保持旧行为。
 */
export function useBackToPreviousRoute(fallback: string) {
  const navigate = useNavigate()
  const canGoBack = useAppStore((s) => s.routeHistory.index > 0)
  return useCallback(() => {
    if (canGoBack) navigate(-1)
    else navigate(fallback)
  }, [canGoBack, fallback, navigate])
}
