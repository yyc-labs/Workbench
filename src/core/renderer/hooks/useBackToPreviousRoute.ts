import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppStore } from '../stores/appStore'

/**
 * 页面级返回按钮：优先返回路由历史栈的上一个页面；没有可退的历史（如独立 AppView 窗口
 * 直接打开某页面）时退回 fallback，保持旧行为。
 *
 * skipPrefixes 用于把一族子路由视为同一个大路由（例如设置页的各分区）：一次后退跨过
 * 栈里连续的同族条目，直接落到进入该族之前的那一页。
 */
export function useBackToPreviousRoute(fallback: string, skipPrefixes?: readonly string[]) {
  const navigate = useNavigate()
  const routeHistory = useAppStore((s) => s.routeHistory)
  return useCallback(() => {
    const { entries, index } = routeHistory
    if (skipPrefixes && skipPrefixes.length > 0) {
      for (let target = index - 1; target >= 0; target -= 1) {
        if (!isWithinRoutePrefixes(entries[target], skipPrefixes)) {
          navigate(-(index - target))
          return
        }
      }
      // 栈里找不到族外条目但页面明明是从别处导航进来的：说明记录栈与路由器脱节（如 store 重建）。
      // 此时退回真实历史一格，好过传送到 fallback 让用户以为丢了上下文。
      if (entries.length > 0 || index > 0) navigate(-1)
      else navigate(fallback)
      return
    }
    if (index > 0) navigate(-1)
    else navigate(fallback)
  }, [fallback, navigate, routeHistory, skipPrefixes])
}

function isWithinRoutePrefixes(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))
}
