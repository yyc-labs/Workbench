import { useEffect, useState } from 'react'

/**
 * 跟随系统深浅色。共享预览组件（Mermaid 主题、PDF 画布底色）需要显式的 `'light' | 'dark'`，
 * 而手机端的主题完全由 CSS `prefers-color-scheme` 驱动，所以这里只读媒体查询。
 */
export function useColorScheme(): 'light' | 'dark' {
  const [scheme, setScheme] = useState<'light' | 'dark'>(() => (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!query) return
    const onChange = () => setScheme(query.matches ? 'dark' : 'light')
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])

  return scheme
}
