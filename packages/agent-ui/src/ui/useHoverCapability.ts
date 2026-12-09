import { useEffect, useState } from 'react'

/**
 * 指针能否「悬停」：鼠标/触控板为 true，触屏（手机、平板）为 false。
 *
 * 共享组件里有一批靠 hover 维持的状态（例如工作过程折叠在指针移出后自动收起）。
 * 触屏没有 hover：点按会先触发 pointerenter 再紧跟 pointerleave，等于「刚点开就判成移出」，
 * 于是折叠会自己关上。凡是依赖 hover 的开合逻辑，都必须先问这里。
 */
const HOVER_CAPABILITY_QUERY = '(hover: hover) and (pointer: fine)'

function readHoverCapability(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return window.matchMedia(HOVER_CAPABILITY_QUERY).matches
}

export function useHoverCapability(): boolean {
  const [canHover, setCanHover] = useState(readHoverCapability)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(HOVER_CAPABILITY_QUERY)
    const sync = () => setCanHover(media.matches)
    // 首帧只是猜测（SSR/嵌入式 WebView 可能在挂载后才定下输入设备），挂载后再校准一次。
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  return canHover
}
