import { Copy, PanelRightOpen } from 'lucide-react'
import { createContext, type ReactNode, useCallback, useMemo, useState } from 'react'
import { ContextCascader, type ContextCascaderSection } from '../../components/ui/ContextCascader'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from './code.clipboard'

export type MarkdownProjectLinkMenuRequest = {
  x: number
  y: number
  relativePath: string
  rootRelativeFallback: string | null
  line?: number
}

export type MarkdownLinkMenuContextValue = {
  open: (request: MarkdownProjectLinkMenuRequest) => void
} | null

export const MarkdownLinkMenuContext = createContext<MarkdownLinkMenuContextValue>(null)

type MarkdownLinkMenuProviderProps = {
  onOpenInWorkspace?: (relativePath: string, rootRelativeFallback: string | null, line?: number) => void
  children: ReactNode
}

/** md 预览链接右键菜单：仅右键链接时提供「在工作区打开」与复制路径，左键语义不变。 */
export function MarkdownLinkMenuProvider({ onOpenInWorkspace, children }: MarkdownLinkMenuProviderProps) {
  const { t } = useI18n()
  const [menu, setMenu] = useState<MarkdownProjectLinkMenuRequest | null>(null)

  const open = useCallback((request: MarkdownProjectLinkMenuRequest) => {
    setMenu(request)
  }, [])
  const value = useMemo<MarkdownLinkMenuContextValue>(() => (onOpenInWorkspace ? { open } : null), [onOpenInWorkspace, open])
  const close = useCallback(() => setMenu(null), [])

  const sections = useMemo<ContextCascaderSection[]>(() => {
    if (!menu) return []
    const items: ContextCascaderSection['items'] = []
    if (onOpenInWorkspace) {
      items.push({
        id: 'open-in-workspace',
        label: t('codeMarkdown.openInWorkspace'),
        icon: <PanelRightOpen className="h-3.5 w-3.5" />,
        onSelect: () => onOpenInWorkspace(menu.relativePath, menu.rootRelativeFallback, menu.line),
      })
    }
    items.push({
      id: 'copy-link-path',
      label: t('codeMarkdown.copyLinkPath'),
      icon: <Copy className="h-3.5 w-3.5" />,
      onSelect: () => {
        const text = menu.line ? `${menu.relativePath}:${menu.line}` : menu.relativePath
        void copyTextToClipboard(text).then((copied) => {
          if (copied) toast.success(t('codeFileTree.copiedToClipboard'))
          else toast.error(t('codeFileTree.copyFailed'))
        })
      },
    })
    return [{ id: 'link', label: t('codeMarkdown.linkActions'), items }]
  }, [menu, onOpenInWorkspace, t])

  return (
    <MarkdownLinkMenuContext.Provider value={value}>
      {children}
      {menu ? <ContextCascader x={menu.x} y={menu.y} title={menu.line ? `${menu.relativePath}:${menu.line}` : menu.relativePath} sections={sections} layout="grouped" unboundedHeight onClose={close} /> : null}
    </MarkdownLinkMenuContext.Provider>
  )
}
