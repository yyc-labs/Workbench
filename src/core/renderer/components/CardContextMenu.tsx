import { useEffect, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Bot, BotMessageSquare, Check, ChevronRight, Code2, FileText, FolderOpen, History, Link2, ListChecks, type LucideIcon, Pin, Play, RefreshCw, Square, Tags, Terminal, Trash2, Zap } from 'lucide-react'
import type { AiRuntimeProfile, CliTool } from '../../shared/types'
import { getAiRuntimeProfileCli, getAiRuntimeProfileLabel } from '../../shared/aiRuntimeProfiles'
import { useI18n } from '../i18n'
import { preloadProjectPane } from '../lib/projectPagePreload'
import { PROJECT_PANES, type ProjectPane } from '../lib/projectPaneNavigation'
import type { ProjectPanePreloadHandle } from './ProjectPaneTabs'
import { UrlPopover, openUrlPopoverItem, type UrlPopoverItem } from './UrlPopover'

/** 项目页面直达区的 pane 展示清单：图标与标签键与项目页标签页保持一致，顺序即 PROJECT_PANES。 */
const PROJECT_PANE_ENTRY_META: Record<ProjectPane, { icon: LucideIcon; labelKey: string }> = {
  code: { icon: Code2, labelKey: 'codeWorkspace.codeTab' },
  aicommit: { icon: Bot, labelKey: 'codeWorkspace.aiCommitTab' },
  transcript: { icon: FileText, labelKey: 'detail.transcript' },
  sessions: { icon: History, labelKey: 'agentHistory.tab' },
  requirements: { icon: ListChecks, labelKey: 'requirement.tab' },
  agent: { icon: BotMessageSquare, labelKey: 'localAgent.tab' },
}

export type CardContextMenuInfo = {
  /** 项目文档链接,与 Home 卡片上的链接展示一致。 */
  items: UrlPopoverItem[]
  tagOptions?: ReadonlyArray<{ value: string; label: string }>
  /** 左键点击「链接」按钮时默认打开的条目回调;未传入时回退到 items[0]。 */
  onOpenDefault?: () => void | Promise<unknown>
}

interface CardContextMenuProps {
  x: number
  y: number
  onClose: () => void
  isRuntimeActive: boolean
  usesTmuxRuntime: boolean
  isDevRunning: boolean
  isDevStopping: boolean
  isOpeningTerminal: boolean
  isStartingRuntime: boolean
  isStoppingRuntime: boolean
  currentCli: CliTool
  defaultRuntimeProfileLabel?: string
  defaultRuntimeProfileCli?: CliTool
  isUsingDefaultAiRuntimeProfile?: boolean
  currentRuntimeProfileLabel?: string
  currentRuntimeProfileId?: string
  aiRuntimeProfiles?: AiRuntimeProfile[]
  isPinned?: boolean
  onStartRuntime: () => void | Promise<unknown>
  onStopRuntime: () => void | Promise<unknown>
  onOpenTerminal: () => void | Promise<unknown>
  onSwitchCli: () => void | Promise<unknown>
  onSelectAiRuntimeProfile?: (profileId: string) => void | Promise<unknown>
  onUseAiRuntimeProfile?: (profileId: string) => void | Promise<unknown>
  onSwitchAndUseAiRuntimeProfile?: (profileId: string) => void | Promise<unknown>
  onStartProject: () => void | Promise<unknown>
  onStopProject: () => void | Promise<unknown>
  /** 右键点击"启动/停止项目"按钮时打开运行任务弹窗的回调;传入后该按钮支持右键配置。 */
  onOpenRunTasks?: () => void | Promise<unknown>
  onAiAutoCommit?: () => void | Promise<unknown>
  aiCommitStatus?: 'idle' | 'running' | 'success' | 'error'
  onOpenFolder: () => void | Promise<unknown>
  onOpenPathTerminal: () => void | Promise<unknown>
  onOpenVsCode: () => void | Promise<unknown>
  onTogglePin?: () => void | Promise<unknown>
  onEditMetadata?: () => void | Promise<unknown>
  /** 打开项目资料/链接管理；传入后底部工具区渲染对应入口。 */
  onManageLinks?: () => void | Promise<unknown>
  onRemoveProject?: () => void | Promise<unknown>
  /** 传入后渲染「项目页面」直达区：点击卡片某个面板并跳转。 */
  onOpenPane?: (pane: ProjectPane) => void | Promise<unknown>
  /** 当前所在面板;命中行高亮显示,点击只关菜单不重复跳转。 */
  activePane?: ProjectPane
  /** 展示在主要操作右侧的信息 popover 数据;传入时渲染 hover 触发的信息按钮。 */
  info?: CardContextMenuInfo
  /** 点击弹窗内非按钮区域时触发(等同点击项目卡片进入项目);未传入时该区域保持无动作。 */
  onEnterProject?: () => void | Promise<unknown>
  /** Stacking layer for the menu surface (default 9998, matching the original CSS). */
  zIndex?: number
}

type MenuTone = 'default' | 'primary' | 'success' | 'warning' | 'danger'

interface MenuAction {
  key: string
  label: string
  icon: React.ReactNode
  show?: boolean
  action: () => void | Promise<unknown>
  disabled?: boolean
  tone?: MenuTone
  /** 附加到按钮上的 title 提示文案。 */
  title?: string
  /** 右键行为;传入后按钮支持右键触发。 */
  contextMenu?: () => void | Promise<unknown>
}

interface AiProfileSubmenuLayout {
  top: number
  left: number
  width: number
  maxHeight: number
}

const AI_PROFILE_SUBMENU_WIDTH = 360
const AI_PROFILE_SUBMENU_MAX_HEIGHT = 280
const AI_PROFILE_SUBMENU_MIN_HEIGHT = 96
const AI_PROFILE_SUBMENU_GAP = 8
/** 菜单卡片距离视口底部的最小间距(底线)。 */
const MENU_MIN_BOTTOM_GAP = 15

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min
  if (value > max) return max
  return value
}

function getIconToneClass(tone: MenuTone = 'default') {
  switch (tone) {
    case 'primary':
      return 'text-primary'
    case 'success':
      return 'text-[color:var(--color-success)]'
    case 'warning':
      return 'text-[color:var(--color-warning)]'
    case 'danger':
      return 'text-[color:var(--color-destructive)]'
    default:
      return 'text-[color:var(--color-muted-foreground)] group-hover:text-[color:var(--color-foreground)]'
  }
}

function getPrimaryActionClass(tone: MenuTone = 'default') {
  switch (tone) {
    case 'primary':
      return 'bg-primary/10 text-primary hover:bg-primary/15'
    case 'success':
      return 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)] hover:bg-[color:var(--color-success-background)]/80'
    case 'danger':
      return 'bg-[color:var(--color-destructive-background)] text-[color:var(--color-destructive)] hover:bg-[color:var(--color-destructive-background)]/80'
    default:
      return 'bg-[color:var(--color-accent)]/60 text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'
  }
}

function getToneBorderColor(tone: MenuTone = 'default') {
  switch (tone) {
    case 'primary':
      return 'color-mix(in srgb, var(--color-primary) 26%, transparent)'
    case 'success':
      return 'color-mix(in srgb, var(--color-success) 28%, transparent)'
    case 'warning':
      return 'color-mix(in srgb, var(--color-warning) 28%, transparent)'
    case 'danger':
      return 'color-mix(in srgb, var(--color-destructive) 28%, transparent)'
    default:
      return 'color-mix(in srgb, var(--color-border) 82%, transparent)'
  }
}

function getClampedMenuPosition({ x, y, menuWidth, menuHeight, viewportPadding, bottomPadding, pointerGap }: { x: number; y: number; menuWidth: number; menuHeight: number; viewportPadding: number; bottomPadding: number; pointerGap: number }) {
  const maxLeft = Math.max(viewportPadding, window.innerWidth - menuWidth - viewportPadding)
  const menuLeft = Math.min(Math.max(viewportPadding, x), maxLeft)
  const spaceBelow = window.innerHeight - y - bottomPadding - pointerGap
  const spaceAbove = y - viewportPadding - pointerGap
  const opensUpward = spaceBelow < menuHeight && spaceAbove > spaceBelow
  const preferredTop = opensUpward ? y - menuHeight - pointerGap : y + pointerGap
  const maxTop = Math.max(viewportPadding, window.innerHeight - menuHeight - bottomPadding)
  const menuTop = Math.min(Math.max(viewportPadding, preferredTop), maxTop)

  return { menuLeft, menuTop, opensUpward }
}

function getClampedAiProfileSubmenuPosition({ triggerRect, viewportPadding, gap }: { triggerRect: DOMRect; viewportPadding: number; gap: number }): AiProfileSubmenuLayout {
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight
  const width = Math.min(AI_PROFILE_SUBMENU_WIDTH, Math.max(180, viewportWidth - viewportPadding * 2))
  const usableHeight = Math.max(64, viewportHeight - viewportPadding * 2)
  const minHeight = Math.min(AI_PROFILE_SUBMENU_MIN_HEIGHT, usableHeight)
  const sideMaxHeight = Math.min(AI_PROFILE_SUBMENU_MAX_HEIGHT, usableHeight)
  const rightLeft = triggerRect.right + gap
  const leftLeft = triggerRect.left - width - gap
  const canOpenRight = rightLeft + width <= viewportWidth - viewportPadding
  const canOpenLeft = leftLeft >= viewportPadding

  if (canOpenRight || canOpenLeft) {
    return {
      left: canOpenRight ? rightLeft : leftLeft,
      top: clamp(triggerRect.top, viewportPadding, Math.max(viewportPadding, viewportHeight - viewportPadding - sideMaxHeight)),
      width,
      maxHeight: sideMaxHeight,
    }
  }

  const availableBelow = viewportHeight - triggerRect.bottom - gap - viewportPadding
  const availableAbove = triggerRect.top - gap - viewportPadding
  const opensBelow = availableBelow >= minHeight || availableBelow >= availableAbove
  const availableHeight = opensBelow ? availableBelow : availableAbove
  const maxHeight = Math.min(AI_PROFILE_SUBMENU_MAX_HEIGHT, Math.max(minHeight, availableHeight))
  const preferredTop = opensBelow ? triggerRect.bottom + gap : triggerRect.top - gap - maxHeight

  return {
    left: clamp(triggerRect.left, viewportPadding, Math.max(viewportPadding, viewportWidth - viewportPadding - width)),
    top: clamp(preferredTop, viewportPadding, Math.max(viewportPadding, viewportHeight - viewportPadding - maxHeight)),
    width,
    maxHeight,
  }
}

export function CardContextMenu({
  x,
  y,
  onClose,
  isRuntimeActive,
  usesTmuxRuntime,
  isDevRunning,
  isDevStopping,
  isOpeningTerminal,
  isStartingRuntime,
  isStoppingRuntime,
  currentCli,
  defaultRuntimeProfileLabel,
  defaultRuntimeProfileCli,
  isUsingDefaultAiRuntimeProfile = false,
  currentRuntimeProfileLabel,
  currentRuntimeProfileId,
  aiRuntimeProfiles = [],
  isPinned,
  onStartRuntime,
  onStopRuntime,
  onOpenTerminal,
  onSwitchCli,
  onSelectAiRuntimeProfile,
  onUseAiRuntimeProfile,
  onSwitchAndUseAiRuntimeProfile,
  onStartProject,
  onStopProject,
  onOpenRunTasks,
  onAiAutoCommit,
  aiCommitStatus = 'idle',
  onOpenFolder,
  onOpenPathTerminal,
  onOpenVsCode,
  onTogglePin,
  onEditMetadata,
  onManageLinks,
  onRemoveProject,
  onOpenPane,
  activePane,
  info,
  onEnterProject,
  zIndex = 9998,
}: CardContextMenuProps) {
  const { t } = useI18n()
  const [actionError, setActionError] = useState<string | null>(null)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [profileSubmenuLayout, setProfileSubmenuLayout] = useState<AiProfileSubmenuLayout | null>(null)
  const [measuredMenuHeight, setMeasuredMenuHeight] = useState<number | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const profileMenuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const profileSubmenuRef = useRef<HTMLDivElement | null>(null)
  const panePreloadRef = useRef<ProjectPanePreloadHandle | null>(null)

  useEffect(
    () => () => {
      panePreloadRef.current?.cancel()
      panePreloadRef.current = null
    },
    [],
  )

  const handleClick = useCallback(
    async (action: () => void | Promise<unknown>) => {
      setActionError(null)
      try {
        await action()
        onClose()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setActionError(message || 'Action failed')
      }
    },
    [onClose],
  )

  // 弹窗空白/信息区点击等价于点击卡片本身；按钮与其它可交互控件各自处理，不落到这里。
  const handleSurfaceClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.stopPropagation()
      if (!onEnterProject) return
      const target = event.target
      if (target instanceof Element && target.closest('button, a[href], input, textarea, select, [role="button"], [role="menuitem"], [role="menuitemradio"]')) return
      void handleClick(onEnterProject)
    },
    [handleClick, onEnterProject],
  )

  const infoItems = info?.items.map((item) =>
    item.onOpen
      ? {
          ...item,
          onOpen: async () => {
            await item.onOpen?.()
            onClose()
          },
        }
      : item,
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && (menuRef.current?.contains(target) || profileSubmenuRef.current?.contains(target))) {
        return
      }
      onClose()
    }
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown)
    }, 0)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [onClose])

  const cliLabel = currentRuntimeProfileLabel || (currentCli === 'codex' ? 'Codex' : 'Claude')
  const runtimeStatusLabel = isRuntimeActive ? `${cliLabel} ${t('common.runtime')} · ${t('common.active')}` : `${t('common.runtime')} · ${t('common.offline')}`
  const devStatusLabel = isDevStopping ? `${t('common.dev')} ${t('common.stopping')}` : isDevRunning ? `${t('common.dev')} ${t('common.running')}` : `${t('common.dev')} ${t('common.offline')}`
  const runtimeActionLabel = usesTmuxRuntime ? t('common.runtimeTerminal') : t('common.runtimeLaunch')
  const canChooseAiRuntimeProfile = Boolean(onSelectAiRuntimeProfile && aiRuntimeProfiles.length > 0)
  const canUseAiRuntimeProfile = Boolean(onUseAiRuntimeProfile && onSwitchAndUseAiRuntimeProfile)
  const renderProfileActions = (profileId: string) => {
    if (!canUseAiRuntimeProfile) return null

    return (
      <span className="ml-2 flex shrink-0 items-center gap-1">
        <button
          type="button"
          className="rounded-full px-2 py-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-card)] hover:text-[color:var(--color-foreground)]"
          aria-label={t('common.useAiProfileOnce')}
          title={t('common.useAiProfileOnce')}
          onClick={() => {
            void handleClick(async () => {
              await onUseAiRuntimeProfile?.(profileId)
            })
          }}
        >
          {t('common.useAiProfileOnce')}
        </button>
        <button
          type="button"
          className="rounded-full bg-[color:var(--color-accent)] px-2 py-1 text-[10px] font-medium text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-primary)]/15"
          aria-label={t('common.useAndSwitchAiProfile')}
          title={t('common.useAndSwitchAiProfile')}
          onClick={() => {
            void handleClick(async () => {
              await onSwitchAndUseAiRuntimeProfile?.(profileId)
            })
          }}
        >
          {t('common.useAndSwitchAiProfile')}
        </button>
      </span>
    )
  }
  const updateProfileSubmenuLayout = useCallback(() => {
    const trigger = profileMenuTriggerRef.current
    if (!trigger) {
      setProfileSubmenuLayout(null)
      return
    }

    setProfileSubmenuLayout(
      getClampedAiProfileSubmenuPosition({
        triggerRect: trigger.getBoundingClientRect(),
        viewportPadding: 10,
        gap: AI_PROFILE_SUBMENU_GAP,
      }),
    )
  }, [])

  useLayoutEffect(() => {
    if (!profileMenuOpen || !canChooseAiRuntimeProfile) {
      setProfileSubmenuLayout(null)
      return
    }

    updateProfileSubmenuLayout()
    const frame = window.requestAnimationFrame(() => {
      updateProfileSubmenuLayout()
    })

    return () => {
      window.cancelAnimationFrame(frame)
    }
  }, [canChooseAiRuntimeProfile, profileMenuOpen, updateProfileSubmenuLayout])

  useEffect(() => {
    if (!profileMenuOpen || !canChooseAiRuntimeProfile) return

    const handleLayout = () => {
      updateProfileSubmenuLayout()
    }
    let observer: ResizeObserver | null = null

    if (typeof ResizeObserver !== 'undefined' && profileMenuTriggerRef.current) {
      observer = new ResizeObserver(handleLayout)
      observer.observe(profileMenuTriggerRef.current)
    }

    window.addEventListener('resize', handleLayout)
    window.addEventListener('scroll', handleLayout, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', handleLayout)
      window.removeEventListener('scroll', handleLayout, true)
    }
  }, [canChooseAiRuntimeProfile, profileMenuOpen, updateProfileSubmenuLayout])

  const profileSubmenuMaxHeight = profileSubmenuLayout?.maxHeight ?? AI_PROFILE_SUBMENU_MAX_HEIGHT
  const profileSubmenuListMaxHeight = Math.max(48, profileSubmenuMaxHeight - 38)

  const primaryActionItems: MenuAction[] = [
    {
      key: 'runtime',
      label: isStartingRuntime ? `${t('common.run')} ${cliLabel}` : isRuntimeActive ? runtimeActionLabel : `${t('common.run')} ${cliLabel}`,
      icon: isStartingRuntime ? <RefreshCw className="h-4 w-4 animate-spin" /> : isRuntimeActive ? isOpeningTerminal ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Terminal className="h-4 w-4" /> : <Zap className="h-4 w-4" />,
      action: isRuntimeActive ? onOpenTerminal : onStartRuntime,
      disabled: isStartingRuntime || (isRuntimeActive && isOpeningTerminal),
      tone: 'primary',
    },
    {
      key: 'dev',
      label: isDevStopping ? t('common.stopping') : isDevRunning ? t('common.stopProject') : t('common.startProject'),
      icon: isDevStopping ? <RefreshCw className="h-4 w-4 animate-spin" /> : isDevRunning ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />,
      action: isDevRunning || isDevStopping ? onStopProject : onStartProject,
      disabled: isDevStopping,
      tone: isDevRunning || isDevStopping ? 'danger' : 'success',
      title: onOpenRunTasks ? t('common.leftClickRunRightClickConfig') : undefined,
      contextMenu: onOpenRunTasks
        ? () => {
            void onOpenRunTasks()
          }
        : undefined,
    },
    {
      key: 'ai-commit',
      label: aiCommitStatus === 'running' ? `AI ${t('common.stopping')}` : t('common.aiAutoCommit'),
      icon: aiCommitStatus === 'running' ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Bot className="h-4 w-4" />,
      show: Boolean(onAiAutoCommit),
      action: onAiAutoCommit ?? (() => undefined),
      disabled: aiCommitStatus === 'running',
      tone: aiCommitStatus === 'error' ? 'danger' : 'default',
    },
  ]
  const primaryActions = primaryActionItems.filter((item) => item.show !== false)

  const openActions: MenuAction[] = [
    {
      key: 'folder',
      label: t('common.folder'),
      icon: <FolderOpen className="h-4 w-4" />,
      action: onOpenFolder,
    },
    {
      key: 'terminal',
      label: t('common.terminal'),
      icon: <Terminal className="h-4 w-4" />,
      action: onOpenPathTerminal,
    },
    {
      key: 'vscode',
      label: 'VS Code',
      icon: <Code2 className="h-4 w-4" />,
      action: onOpenVsCode,
    },
  ]

  const utilityActionItems: MenuAction[] = [
    {
      key: 'ai-profile',
      label: t('common.switchAndUseAiProfile'),
      icon: <Bot className="h-3.5 w-3.5" />,
      action: onSwitchCli,
      tone: 'primary',
    },
    {
      key: 'pin',
      label: isPinned ? t('common.unpinProject') : t('common.pinProject'),
      icon: <Pin className="h-3.5 w-3.5" />,
      show: Boolean(onTogglePin),
      action: onTogglePin ?? (() => undefined),
      tone: isPinned ? 'warning' : 'default',
    },
    {
      key: 'metadata',
      label: t('common.classificationTags'),
      icon: <Tags className="h-3.5 w-3.5" />,
      show: Boolean(onEditMetadata),
      action: onEditMetadata ?? (() => undefined),
      tone: 'default',
    },
    {
      key: 'manage-links',
      label: t('documentation.manageLinks'),
      icon: <Link2 className="h-3.5 w-3.5" />,
      show: Boolean(onManageLinks),
      action: onManageLinks ?? (() => undefined),
      tone: 'default',
    },
  ]
  const utilityActions = utilityActionItems.filter((item) => item.show !== false)

  const dangerActionItems: MenuAction[] = [
    {
      key: 'stop-runtime',
      label: isStoppingRuntime ? t('common.stopping') : t('common.stopRuntime'),
      icon: isStoppingRuntime ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3.5 w-3.5" />,
      show: isRuntimeActive,
      action: onStopRuntime,
      disabled: isStoppingRuntime,
      tone: 'danger',
    },
    {
      key: 'remove-project',
      label: t('common.removeProject'),
      icon: <Trash2 className="h-3.5 w-3.5" />,
      show: Boolean(onRemoveProject),
      action: onRemoveProject ?? (() => undefined),
      tone: 'danger',
    },
  ]
  const dangerActions = dangerActionItems.filter((item) => item.show !== false)

  const viewportPadding = 10
  const pointerGap = 8
  const menuWidth = Math.min(384, Math.max(304, window.innerWidth - viewportPadding * 2))
  const estimatedMenuHeight = 196 + (onOpenPane ? 84 : 0) + (dangerActions.length > 0 ? 48 : 0)
  const menuHeight = measuredMenuHeight ?? estimatedMenuHeight
  const { menuLeft, menuTop, opensUpward } = getClampedMenuPosition({
    x,
    y,
    menuWidth,
    menuHeight,
    viewportPadding,
    bottomPadding: MENU_MIN_BOTTOM_GAP,
    pointerGap,
  })

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const height = el.offsetHeight
    setMeasuredMenuHeight((prev) => (prev === height ? prev : height))
  })

  const dangerActionsBlock = dangerActions.length > 0 && (
    <div className={`grid gap-0.5 border-[color:var(--color-border)]/70 ${opensUpward ? 'border-b pb-1.5' : 'border-t pt-1.5'}`} style={{ gridTemplateColumns: `repeat(${dangerActions.length}, minmax(0, 1fr))` }}>
      {dangerActions.map((item) => (
        <button
          key={item.label}
          disabled={item.disabled}
          className={`group flex min-w-0 items-center justify-center gap-1.5 rounded-[10px] px-2 py-2 text-[11.5px] font-medium text-[color:var(--color-destructive)] transition-colors hover:bg-[color:var(--color-destructive-background)] ${item.disabled ? 'cursor-not-allowed opacity-60' : ''}`}
          onClick={() => {
            void handleClick(item.action)
          }}
        >
          <span className="shrink-0">{item.icon}</span>
          <span className="truncate">{item.label}</span>
        </button>
      ))}
    </div>
  )

  const profileSubmenu =
    profileMenuOpen && canChooseAiRuntimeProfile ? (
      <div
        ref={profileSubmenuRef}
        role="menu"
        className="fixed overflow-hidden rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/98 p-1.5 text-[color:var(--color-popover-foreground)] shadow-[var(--shadow-popover)] backdrop-blur-[18px]"
        style={{
          zIndex: zIndex + 22,
          top: profileSubmenuLayout?.top ?? 0,
          left: profileSubmenuLayout?.left ?? 0,
          width: profileSubmenuLayout?.width ?? AI_PROFILE_SUBMENU_WIDTH,
          maxHeight: profileSubmenuMaxHeight,
          visibility: profileSubmenuLayout ? 'visible' : 'hidden',
          WebkitBackdropFilter: 'saturate(160%) blur(18px)',
        }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div className="px-2 pb-1.5 pt-1 text-[10px] font-medium uppercase tracking-[0.12em] text-[color:var(--color-muted-foreground)]">{t('common.useAiProfile')}</div>
        <div className="overflow-auto" style={{ maxHeight: profileSubmenuListMaxHeight }}>
          <div
            role="menuitemradio"
            aria-checked={isUsingDefaultAiRuntimeProfile}
            className={`group flex w-full min-w-0 items-center gap-2 rounded-[13px] px-2.5 py-2 text-left text-xs transition-colors ${isUsingDefaultAiRuntimeProfile ? 'bg-primary/10 text-primary' : 'text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
              onClick={() => {
                void handleClick(async () => {
                  await onSelectAiRuntimeProfile?.('')
                })
              }}
            >
              <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[color:var(--color-accent)]">{(defaultRuntimeProfileCli ?? currentCli) === 'codex' ? <Terminal className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {t('common.default')} · {defaultRuntimeProfileLabel ?? currentRuntimeProfileLabel ?? currentCli}
                </span>
                <span className="mt-0.5 block truncate text-[10px] text-[color:var(--color-muted-foreground)]">{t('settingsRuntime.activeRuntimeProfile')}</span>
              </span>
              {isUsingDefaultAiRuntimeProfile ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
            </button>
            {renderProfileActions('')}
          </div>
          {aiRuntimeProfiles.map((profile) => {
            const selected = !isUsingDefaultAiRuntimeProfile && profile.id === currentRuntimeProfileId
            const profileCli = getAiRuntimeProfileCli(profile, currentCli)

            return (
              <div
                key={profile.id}
                role="menuitemradio"
                aria-checked={selected}
                className={`group flex w-full min-w-0 items-center gap-2 rounded-[13px] px-2.5 py-2 text-left text-xs transition-colors ${selected ? 'bg-primary/10 text-primary' : 'text-[color:var(--color-foreground)] hover:bg-[color:var(--color-accent)]'}`}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none"
                  onClick={() => {
                    void handleClick(async () => {
                      await onSelectAiRuntimeProfile?.(profile.id)
                    })
                  }}
                >
                  <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[color:var(--color-accent)]">{profileCli === 'codex' ? <Terminal className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{getAiRuntimeProfileLabel(profile, currentCli)}</span>
                    <span className="mt-0.5 block truncate text-[10px] text-[color:var(--color-muted-foreground)]">{profile.kind === 'custom' ? profile.command || profileCli : profileCli}</span>
                  </span>
                  {selected ? <Check className="h-3.5 w-3.5 shrink-0" /> : null}
                </button>
                {renderProfileActions(profile.id)}
              </div>
            )
          })}
        </div>
      </div>
    ) : null

  return createPortal(
    <>
      <div
        ref={menuRef}
        className={`fixed rounded-[22px] p-2${onEnterProject ? ' cursor-pointer' : ''}`}
        style={{
          zIndex,
          top: menuTop,
          left: menuLeft,
          width: menuWidth,
          background: 'linear-gradient(180deg, color-mix(in srgb, var(--color-popover) 98%, var(--color-primary) 2%) 0%, var(--color-popover) 48%)',
          border: '1px solid color-mix(in srgb, var(--color-border) 92%, transparent)',
          backdropFilter: 'saturate(150%) blur(14px)',
          WebkitBackdropFilter: 'saturate(150%) blur(14px)',
          boxShadow: 'var(--shadow-popover)',
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={handleSurfaceClick}
        onContextMenu={(e) => e.preventDefault()}
      >
        {actionError && (
          <div
            className="mb-2 rounded-[16px] border px-3 py-2 text-xs whitespace-pre-line"
            style={{
              borderColor: 'color-mix(in srgb, var(--color-destructive) 35%, transparent)',
              background: 'color-mix(in srgb, var(--color-destructive-background) 88%, transparent)',
              color: 'var(--color-destructive)',
            }}
          >
            {actionError}
          </div>
        )}

        {opensUpward && dangerActionsBlock}

        <div className="px-2 pb-2.5 pt-1.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[color:var(--color-muted-foreground)]">{t('common.projectActions')}</span>
            <span className="flex shrink-0 items-center gap-1">
              <span className="rounded-full bg-[color:var(--color-accent)] px-2 py-0.5 text-[10px] font-medium text-primary">{cliLabel}</span>
              <span className={`rounded-full px-2 py-0.5 text-[10px] ${isDevRunning || isDevStopping ? 'bg-[color:var(--color-success-background)] text-[color:var(--color-success)]' : 'bg-[color:var(--color-accent)] text-[color:var(--color-muted-foreground)]'}`}>{devStatusLabel}</span>
            </span>
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[color:var(--color-foreground)]">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isRuntimeActive ? 'bg-[color:var(--color-success)]' : 'bg-[color:var(--color-muted-foreground)]/55'}`} />
            <span className="truncate">{runtimeStatusLabel}</span>
          </div>
        </div>

        <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.max(1, primaryActions.length + (info ? 1 : 0))}, minmax(0, 1fr))` }}>
          {primaryActions.map((item) => (
            <button
              key={item.key}
              disabled={item.disabled}
              className={`group flex min-w-0 items-center gap-1.5 rounded-[14px] border px-2 py-2.5 text-left transition-colors ${getPrimaryActionClass(item.tone)} ${item.disabled ? 'cursor-not-allowed opacity-60' : ''}`}
              style={{ borderColor: getToneBorderColor(item.tone) }}
              title={item.title ?? item.label}
              onClick={() => {
                void handleClick(item.action)
              }}
              onContextMenu={
                item.contextMenu
                  ? (event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      onClose()
                      void item.contextMenu?.()
                    }
                  : undefined
              }
            >
              <span className="inline-flex shrink-0 items-center justify-center">{item.icon}</span>
              <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold">{item.label}</span>
            </button>
          ))}
          {info && (
            <UrlPopover items={infoItems ?? []} tagOptions={info.tagOptions} zIndex={zIndex + 20} forcePopover triggerClassName="w-full">
              <button
                type="button"
                className="group flex h-full min-w-0 w-full items-center gap-1.5 rounded-[14px] border bg-[color:var(--color-accent)]/60 px-2 py-2.5 text-left text-[color:var(--color-foreground)] transition-colors hover:bg-[color:var(--color-accent)]"
                style={{ borderColor: 'color-mix(in srgb, var(--color-border) 82%, transparent)' }}
                aria-label={t('common.projectInfo')}
                title={t('common.links')}
                onClick={() => {
                  const openDefault = info?.onOpenDefault
                  const first = infoItems?.[0]
                  if (!openDefault && !first) return
                  void handleClick(async () => {
                    if (openDefault) {
                      await openDefault()
                      return
                    }
                    await openUrlPopoverItem(first!)
                  })
                }}
              >
                <span className="inline-flex shrink-0 items-center justify-center">
                  <BookOpen className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold">{t('common.links')}</span>
              </button>
            </UrlPopover>
          )}
        </div>

        {onOpenPane && (
          <div className="mt-2.5">
            <div className="px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[color:var(--color-muted-foreground)]">{t('home.projectPagesTitle')}</div>
            <div className="mt-0.5 grid grid-cols-3 gap-0.5">
              {PROJECT_PANES.map((pane) => {
                const meta = PROJECT_PANE_ENTRY_META[pane]
                const Icon = meta.icon
                const isActivePane = pane === activePane
                return (
                  <button
                    key={pane}
                    type="button"
                    className={`group flex min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5 text-left transition-colors ${isActivePane ? 'bg-primary/10' : 'hover:bg-[color:var(--color-accent)]'}`}
                    onMouseEnter={() => {
                      if (isActivePane) return
                      panePreloadRef.current?.cancel()
                      panePreloadRef.current = preloadProjectPane(pane, { intent: 'intent' })
                    }}
                    onMouseLeave={() => {
                      panePreloadRef.current?.cancel()
                      panePreloadRef.current = null
                    }}
                    onClick={() => {
                      panePreloadRef.current?.cancel()
                      panePreloadRef.current = null
                      if (isActivePane) {
                        onClose()
                        return
                      }
                      preloadProjectPane(pane, { intent: 'navigate' })
                      void handleClick(() => onOpenPane(pane))
                    }}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${isActivePane ? 'text-primary' : 'text-[color:var(--color-muted-foreground)] group-hover:text-[color:var(--color-foreground)]'}`} strokeWidth={1.8} />
                    <span className={`min-w-0 truncate text-[11.5px] font-medium ${isActivePane ? 'text-primary' : 'text-[color:var(--color-foreground)]'}`}>{t(meta.labelKey)}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div className="mt-1.5 grid grid-cols-3 gap-0.5 border-t border-[color:var(--color-border)]/70 pt-1.5">
          {openActions.map((item) => (
            <button
              key={item.label}
              className="group flex min-w-0 items-center gap-2 rounded-[10px] px-2 py-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]"
              onClick={() => {
                void handleClick(item.action)
              }}
            >
              <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-[color:var(--color-accent)] ${getIconToneClass(item.tone)}`}>{item.icon}</span>
              <span className="min-w-0 truncate text-[11.5px] font-medium text-[color:var(--color-foreground)]">{item.label}</span>
            </button>
          ))}
        </div>

        {utilityActions.length > 0 && (
          <div className="mt-1.5 flex items-center gap-0.5 border-t border-[color:var(--color-border)]/70 pt-1.5">
            {utilityActions.map((item) => {
              const isAiProfileAction = item.key === 'ai-profile'
              const isIconOnly = item.key === 'pin' || item.key === 'metadata' || item.key === 'manage-links'

              if (isIconOnly) {
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={`group inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors hover:bg-[color:var(--color-accent)] ${getIconToneClass(item.tone)}`}
                    title={item.label}
                    aria-label={item.label}
                    onClick={() => {
                      void handleClick(item.action)
                    }}
                  >
                    {item.icon}
                  </button>
                )
              }

              return (
                <button
                  key={item.key}
                  ref={isAiProfileAction ? profileMenuTriggerRef : undefined}
                  type="button"
                  className="group flex min-w-0 flex-1 items-center gap-1.5 rounded-[10px] px-2 py-2 text-left text-[11.5px] font-medium text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
                  aria-haspopup={isAiProfileAction && canChooseAiRuntimeProfile ? 'menu' : undefined}
                  aria-expanded={isAiProfileAction && canChooseAiRuntimeProfile ? profileMenuOpen : undefined}
                  title={item.label}
                  onClick={() => {
                    if (isAiProfileAction && canChooseAiRuntimeProfile) {
                      setProfileMenuOpen((current) => !current)
                      return
                    }
                    void handleClick(item.action)
                  }}
                >
                  <span className="shrink-0">{item.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {isAiProfileAction && canChooseAiRuntimeProfile ? <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${profileMenuOpen ? 'rotate-90' : ''}`} /> : null}
                </button>
              )
            })}
          </div>
        )}

        {!opensUpward && dangerActionsBlock && <div className="mt-1.5">{dangerActionsBlock}</div>}
      </div>
      {profileSubmenu}
    </>,
    document.body,
  )
}
