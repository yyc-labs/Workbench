import { ArrowUpRight, ChevronUp, FilePenLine, FilePlus2, Files, type LucideIcon, Trash2 } from 'lucide-react'
import { type MouseEvent, useState } from 'react'
import { useI18n } from '../../i18n'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import { parentDirectory } from '../code/code.helpers'
import { AgentTurnChangesContextMenu } from './AgentTurnChangesContextMenu'
import type { AgentTurnChangedFile } from './agent.turnChanges'

type KindStyle = {
  icon: LucideIcon
  labelKey: string
  /** 类型徽标与图标底色，按改动类型区分（新建/修改/删除）。 */
  badge: string
  iconBox: string
}

const KIND_STYLES: Record<AgentTurnChangedFile['kind'], KindStyle> = {
  create: {
    icon: FilePlus2,
    labelKey: 'localAgent.turnChanges.kinds.create',
    badge: 'border-[color:var(--color-success)]/30 bg-[color:var(--color-success)]/12 text-[color:var(--color-success)]',
    iconBox: 'border-[color:var(--color-success)]/28 bg-[color:var(--color-success)]/12 text-[color:var(--color-success)]',
  },
  overwrite: {
    icon: FilePenLine,
    labelKey: 'localAgent.turnChanges.kinds.overwrite',
    badge: 'border-[color:var(--color-warning)]/30 bg-[color:var(--color-warning)]/12 text-[color:var(--color-warning)]',
    iconBox: 'border-[color:var(--color-warning)]/28 bg-[color:var(--color-warning)]/12 text-[color:var(--color-warning)]',
  },
  delete: {
    icon: Trash2,
    labelKey: 'localAgent.turnChanges.kinds.delete',
    badge: 'border-[color:var(--color-destructive)]/30 bg-[color:var(--color-destructive)]/12 text-[color:var(--color-destructive)]',
    iconBox: 'border-[color:var(--color-destructive)]/28 bg-[color:var(--color-destructive)]/12 text-[color:var(--color-destructive)]',
  },
}

/** 多文件时用中性图标与底色：一轮混着新建/删除，不该拿出某一个文件的类型当门面。 */
const MULTI_ICON_BOX = 'border-[color:var(--color-border)] bg-[color:var(--color-accent)]/60 text-[color:var(--color-muted-foreground)]'

type AgentTurnChangesCardProps = {
  /** 本轮改动文件（已按路径合并）：无论多少个，都只出一张卡片。 */
  files: AgentTurnChangedFile[]
  /** 点击卡片：打开右栏「概览」，本轮改动列在其中的审阅分区。 */
  onOpen?: () => void
  /** 右栏概览正看着：此时再点就是收起，图标与提示同步换成收起语义。 */
  expanded?: boolean
}

/**
 * 一轮对话结束后的改动大卡片：整轮只出现一张，不随文件数量增长。
 * 单个文件按该文件呈现（类型图标 + 文件名 + 目录）；多个文件按整轮汇总
 * （文件数 + 文件名列表 + 增删合计）。
 * 点击打开右栏概览（审阅分区集中列出本轮改动），不在卡内做钻取。
 * 没有改动时调用方不渲染。
 */
export function AgentTurnChangesCard({ files, onOpen, expanded = false }: AgentTurnChangesCardProps) {
  const { t } = useI18n()
  // 右键菜单的坐标：卡片本身不拥有菜单内容，只负责把点击位置传给它。
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  if (files.length === 0) return null

  const multi = files.length > 1
  const single = files[0]
  const style = multi ? null : KIND_STYLES[single.kind]
  const Icon = style ? style.icon : Files
  const iconBox = style ? style.iconBox : MULTI_ICON_BOX
  const clickable = Boolean(onOpen)
  const totalAdded = files.reduce((sum, file) => sum + file.added, 0)
  const totalRemoved = files.reduce((sum, file) => sum + file.removed, 0)
  const title = multi ? t('localAgent.turnChanges.multiTitle', { count: String(files.length) }) : fileNameFromRelativePath(single.path)
  const detail = multi ? files.map((file) => fileNameFromRelativePath(file.path)).join(t('localAgent.turnChanges.separator')) : (parentDirectory(single.path) ?? t('localAgent.rail.projectRoot'))

  const content = (
    <>
      <span className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] border ${iconBox}`}>
        <Icon className="h-4 w-4" strokeWidth={1.8} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-medium leading-5 text-[color:var(--color-foreground)]">{title}</span>
          {style ? <span className={`shrink-0 rounded-full border px-1.5 py-px text-[10px] leading-4 ${style.badge}`}>{t(style.labelKey)}</span> : null}
          {!multi && single.scope === 'absolute' ? <span className="shrink-0 rounded-full border border-[color:var(--color-border)]/60 px-1.5 py-px text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{t('localAgent.rail.externalTag')}</span> : null}
        </span>
        <span className={`min-w-0 truncate text-[10.5px] leading-4 text-[color:var(--color-muted-foreground)] ${multi ? '' : 'font-mono'}`}>{detail}</span>
      </span>
      <span className="flex shrink-0 items-center gap-2 text-[11px] tabular-nums">
        <span className="text-[color:var(--color-success)]">+{totalAdded}</span>
        <span className="text-[color:var(--color-destructive)]">-{totalRemoved}</span>
      </span>
      {clickable ? (
        expanded ? (
          <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
        ) : (
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)] opacity-0 transition-opacity group-hover/turn-file:opacity-100" strokeWidth={1.8} />
        )
      ) : null}
    </>
  )
  const shellClassName = 'flex w-full min-w-0 items-center gap-3 rounded-[16px] px-3.5 py-3 text-left'
  const openMenuAtPointer = (event: MouseEvent) => {
    // 卡片主行动是左键开概览；右键改成「复制改动清单」，不触发左键行为。
    event.preventDefault()
    event.stopPropagation()
    setMenuAt({ x: event.clientX, y: event.clientY })
  }
  const hint = t('localAgent.turnChanges.contextMenuHint')
  const menu = menuAt ? <AgentTurnChangesContextMenu x={menuAt.x} y={menuAt.y} files={files} onClose={() => setMenuAt(null)} /> : null

  if (!clickable) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: 右键复制是附加入口；不可点击的卡片本来就不是可聚焦控件，键盘用户走的是可点击变体的按钮
      <div title={`${files.map((file) => file.path).join('\n')}\n${hint}`} onContextMenu={openMenuAtPointer} className={`surface-card ${shellClassName}`}>
        {content}
        {menu}
      </div>
    )
  }
  return (
    <button
      type="button"
      title={`${files.map((file) => file.path).join('\n')}\n${t(expanded ? 'localAgent.turnChanges.collapse' : 'localAgent.turnChanges.open')}\n${hint}`}
      onClick={onOpen}
      onContextMenu={openMenuAtPointer}
      className={`surface-card surface-card-hover group/turn-file cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-primary)]/35 ${shellClassName}`}
    >
      {content}
      {menu}
    </button>
  )
}
