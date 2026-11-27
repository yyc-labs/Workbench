import { FileText, ListChecks, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ContextCascader } from '../../components/ui/ContextCascader'
import type { InterpolationValues } from '../../i18n/messages'
import type { RequirementViewTarget } from './requirementPage.draft'

type RequirementViewerTabsProps = {
  targets: RequirementViewTarget[]
  activeId: string | null
  onSelect: (target: RequirementViewTarget) => void
  onClose: (target: RequirementViewTarget) => void
  /** 右键卡片里的一次性动作：清空全部历史标签。 */
  onCloseAll: () => void
  t: (key: string, values?: InterpolationValues) => string
}

function tabKey(target: RequirementViewTarget) {
  return `${target.kind}:${target.id}`
}

function tabIcon(target: RequirementViewTarget) {
  if (target.kind === 'file') return <FileText className="h-3 w-3 shrink-0" />
  if (target.kind === 'requirement') return <ListChecks className="h-3 w-3 shrink-0" />
  return <Sparkles className="h-3 w-3 shrink-0" />
}

/** 查看区顶部的历史标签：中间区域看过什么，这里就能一键切回去；右键任意标签出「关闭所有标签」卡片。 */
export function RequirementViewerTabs({ targets, activeId, onSelect, onClose, onCloseAll, t }: RequirementViewerTabsProps) {
  const barRef = useRef<HTMLDivElement | null>(null)
  const [menu, setMenu] = useState<{ target: RequirementViewTarget; x: number; y: number } | null>(null)

  // 激活标签可能被新增/切换顶出可视区（比如从右侧列表打开靠后的需求），自动滚回来。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 读的是 DOM 上的激活态，activeId/targets.length 是「重渲染后再滚动」的触发信号
  useEffect(() => {
    const active = barRef.current?.querySelector('[data-active="true"]')
    active?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
  }, [activeId, targets.length])

  if (targets.length === 0) return null
  return (
    <div ref={barRef} role="tablist" aria-label={t('requirement.viewer.tabsAria')} className="flex h-12 shrink-0 items-center gap-1 overflow-x-auto border-b border-[color:var(--color-border)]/60 px-2">
      {targets.map((target) => {
        const key = tabKey(target)
        const active = key === activeId
        return (
          <div
            key={key}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            data-active={active ? 'true' : undefined}
            className={`group inline-flex h-7 shrink-0 items-center gap-1 rounded-full border pl-2.5 pr-1 text-[11px] transition-colors ${
              active ? 'border-[color:var(--color-border)] bg-[color:var(--color-card)] text-[color:var(--color-foreground)]' : 'border-transparent text-[color:var(--color-muted-foreground)] hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]'
            }`}
            title={target.label}
            onContextMenu={(event) => {
              event.preventDefault()
              setMenu({ target, x: event.clientX, y: event.clientY })
            }}
          >
            <button type="button" onClick={() => onSelect(target)} className="inline-flex min-w-0 items-center gap-1">
              {tabIcon(target)}
              <span className="max-w-[180px] truncate">{target.label}</span>
            </button>
            <button
              type="button"
              onClick={() => onClose(target)}
              aria-label={target.label}
              className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] opacity-0 transition-opacity hover:bg-[color:var(--color-card)] hover:text-[color:var(--color-foreground)] group-hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )
      })}
      {menu ? (
        <ContextCascader
          x={menu.x}
          y={menu.y}
          title={menu.target.label}
          sections={[{ id: 'close', label: t('requirement.viewer.menuClose'), items: [{ id: 'close-all', label: t('requirement.viewer.closeAll'), icon: <X className="h-3.5 w-3.5" />, onSelect: onCloseAll }] }]}
          layout="grouped"
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  )
}
