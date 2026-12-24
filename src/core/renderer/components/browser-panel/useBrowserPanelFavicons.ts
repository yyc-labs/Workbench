import { useEffect, useRef, useState } from 'react'
import { readBrowserPanelFaviconCache, saveBrowserPanelFavicon, subscribeBrowserPanelStorage } from '../../lib/browserPanelStorage'

/**
 * 站点 favicon 的 origin 提取：必须是完整 http(s) URL。
 * 裸 host（如 "zhipin.com"）会被 new URL 当成相对路径，主进程解析不到 origin。
 */
export function browserFaviconOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

/**
 * 按 origin 取站点图标：首帧直接读持久化缓存占位，避免先闪默认徽章；
 * 主进程返回真实图标后覆盖缓存与显示；拿不到时保留缓存，从未缓存过才回落首字母/地球。
 */
export function useBrowserPanelFavicons(urls: readonly string[]): Record<string, string | null> {
  const origins = [...new Set(urls.map(browserFaviconOrigin).filter((origin): origin is string => origin !== null))]
  const originKey = origins.join('\n')
  const [icons, setIcons] = useState<Record<string, string | null>>(() => readBrowserPanelFaviconCache())
  const inFlightRef = useRef(new Set<string>())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(
    () =>
      subscribeBrowserPanelStorage(() => {
        setIcons((current) => {
          const cached = readBrowserPanelFaviconCache()
          const next = { ...current }
          let changed = false
          for (const [origin, icon] of Object.entries(cached)) {
            if (next[origin] === icon) continue
            next[origin] = icon
            changed = true
          }
          return changed ? next : current
        })
      }),
    [],
  )

  useEffect(() => {
    const missing = (originKey ? originKey.split('\n') : []).filter((origin) => !inFlightRef.current.has(origin))
    if (missing.length === 0) return
    for (const origin of missing) inFlightRef.current.add(origin)
    // 只按组件是否卸载丢弃结果：originKey 变化重跑 effect 时，飞行中的请求结果仍要落地。
    void Promise.all(
      missing.map(async (origin) => {
        try {
          return [origin, await window.electronAPI.getBrowserPanelFavicon(origin)] as const
        } catch {
          return [origin, null] as const
        }
      }),
    ).then((results) => {
      if (!mountedRef.current) return
      setIcons((current) => {
        const next = { ...current }
        let changed = false
        for (const [origin, icon] of results) {
          if (icon) {
            // 与缓存一致就不替换，避免无谓的重渲染与写盘。
            if (current[origin] === icon) continue
            saveBrowserPanelFavicon(origin, icon)
            next[origin] = icon
            changed = true
          } else if (next[origin] === undefined) {
            next[origin] = null
            changed = true
          }
        }
        return changed ? next : current
      })
    })
  }, [originKey])

  return icons
}
