import { Check, Copy, FileText, PanelRightOpen, Replace } from 'lucide-react'
import { createContext, type ReactNode, useCallback, useMemo, useState } from 'react'
import { ContextCascader, type ContextCascaderSection } from '../../components/ui/ContextCascader'
import { toast } from '../../components/ui/toast'
import { useI18n } from '../../i18n'
import { copyTextToClipboard } from './code.clipboard'
import { useMarkdownLinkOpenMode } from './code.markdownLinkOpenMode'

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
  /** 「替换工作区最后一个面板」：复用最后一个面板与布局位置，不新增面板。 */
  onOpenInWorkspaceReplaceLast?: (relativePath: string, rootRelativeFallback: string | null, line?: number) => void
  /** 「内容区切换文件」：在主编辑内容区切到该文件的实时内容。 */
  onOpenInContentArea?: (relativePath: string, rootRelativeFallback: string | null, line?: number) => void
  children: ReactNode
}

/** md 预览链接右键菜单：选择打开方式即保存为全局默认模式，之后左键点击链接按该模式执行。 */
export function MarkdownLinkMenuProvider({ onOpenInWorkspace, onOpenInWorkspaceReplaceLast, onOpenInContentArea, children }: MarkdownLinkMenuProviderProps) {
  const { t } = useI18n()
  const [mode, setMode] = useMarkdownLinkOpenMode()
  const [menu, setMenu] = useState<MarkdownProjectLinkMenuRequest | null>(null)

  const open = useCallback((request: MarkdownProjectLinkMenuRequest) => {
    setMenu(request)
  }, [])
  const hasActions = Boolean(onOpenInWorkspace || onOpenInWorkspaceReplaceLast || onOpenInContentArea)
  const value = useMemo<MarkdownLinkMenuContextValue>(() => (hasActions ? { open } : null), [hasActions, open])
  const close = useCallback(() => setMenu(null), [])

  const sections = useMemo<ContextCascaderSection[]>(() => {
    if (!menu) return []
    const modeItems: ContextCascaderSection['items'] = []
    if (onOpenInWorkspace) {
      const isCurrent = mode === 'workspace'
      modeItems.push({
        id: 'open-in-workspace',
        label: t('codeMarkdown.openInWorkspace'),
        icon: isCurrent ? <Check className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />,
        count: isCurrent ? t('codeMarkdown.currentLinkMode') : undefined,
        onSelect: () => {
          setMode('workspace')
          onOpenInWorkspace(menu.relativePath, menu.rootRelativeFallback, menu.line)
        },
      })
    }
    if (onOpenInWorkspaceReplaceLast) {
      const isCurrent = mode === 'workspace-replace-last'
      modeItems.push({
        id: 'open-in-workspace-replace-last',
        label: t('codeMarkdown.openInWorkspaceReplaceLast'),
        icon: isCurrent ? <Check className="h-3.5 w-3.5" /> : <Replace className="h-3.5 w-3.5" />,
        count: isCurrent ? t('codeMarkdown.currentLinkMode') : undefined,
        onSelect: () => {
          setMode('workspace-replace-last')
          onOpenInWorkspaceReplaceLast(menu.relativePath, menu.rootRelativeFallback, menu.line)
        },
      })
    }
    if (onOpenInContentArea) {
      const isCurrent = mode === 'content-area'
      modeItems.push({
        id: 'open-in-content-area',
        label: t('codeMarkdown.openInContentArea'),
        icon: isCurrent ? <Check className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />,
        count: isCurrent ? t('codeMarkdown.currentLinkMode') : undefined,
        onSelect: () => {
          setMode('content-area')
          onOpenInContentArea(menu.relativePath, menu.rootRelativeFallback, menu.line)
        },
      })
    }
    const result: ContextCascaderSection[] = []
    if (modeItems.length > 0) {
      result.push({ id: 'link-open-mode', label: t('codeMarkdown.linkOpenMode'), items: modeItems })
    }
    result.push({
      id: 'link',
      label: t('codeMarkdown.linkActions'),
      items: [
        {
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
        },
      ],
    })
    return result
  }, [menu, mode, onOpenInContentArea, onOpenInWorkspace, onOpenInWorkspaceReplaceLast, setMode, t])

  return (
    <MarkdownLinkMenuContext.Provider value={value}>
      {children}
      {menu ? <ContextCascader x={menu.x} y={menu.y} title={menu.line ? `${menu.relativePath}:${menu.line}` : menu.relativePath} sections={sections} layout="grouped" unboundedHeight onClose={close} /> : null}
    </MarkdownLinkMenuContext.Provider>
  )
}
