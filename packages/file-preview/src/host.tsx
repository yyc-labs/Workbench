import { createContext, type ReactNode, useContext, useMemo } from 'react'
import { translateWithDefaults } from './i18n'
import type { FilePreviewServices } from './types'

/**
 * 宿主能力注入点。
 *
 * 与 agent-ui 的 `AgentUiProvider` 同一思路：共享组件不 import 宿主的 i18n、
 * electronAPI 或原生插件，能力缺失时对应入口降级/隐藏。
 */
const fallback: FilePreviewServices = { t: (key) => key, theme: 'light' }

const FilePreviewContext = createContext<FilePreviewServices>(fallback)

export function FilePreviewProvider({ services, children }: { services: FilePreviewServices; children: ReactNode }) {
  return <FilePreviewContext.Provider value={services}>{children}</FilePreviewContext.Provider>
}

export function useFilePreview(): FilePreviewServices {
  return useContext(FilePreviewContext)
}

/** 带包内兜底文案的 t：移植自桌面的渲染器里直接用它，不必层层传 t。 */
export function useFilePreviewT(): (key: string, params?: Record<string, string | number>) => string {
  const { t } = useFilePreview()
  return useMemo(() => (key: string, params?: Record<string, string | number>) => translateWithDefaults(t, key, params), [t])
}

/** 宿主没注入 copyText 时的默认实现：navigator.clipboard，再退到 execCommand。 */
export async function copyText(services: FilePreviewServices, text: string): Promise<boolean> {
  if (services.copyText) return services.copyText(text)
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.readOnly = true
      area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
      document.body.append(area)
      area.select()
      const copied = document.execCommand('copy')
      area.remove()
      return copied
    } catch {
      return false
    }
  }
}
