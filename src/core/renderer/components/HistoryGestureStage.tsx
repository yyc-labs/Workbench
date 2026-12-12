import { Bot, Code2, FileSearch, FileText, FolderOpen, GraduationCap, Home, ListChecks, type LucideIcon, MessagesSquare, MoveLeft, MoveRight, Route as RouteIcon, Settings } from 'lucide-react'
import { type ReactNode, useMemo } from 'react'
import type { HistoryGesturePreview } from '../hooks/useMouseGestureNavigator'
import { useI18n } from '../i18n'
import { describeRouteHistoryPath, type RouteHistoryEntry, type RouteHistoryIcon } from '../lib/routeHistoryDisplay'
import { useAppStore } from '../stores/appStore'

export const routeHistoryIconMap: Record<RouteHistoryIcon, LucideIcon> = {
  home: Home,
  learning: GraduationCap,
  preview: FileSearch,
  project: FolderOpen,
  code: Code2,
  ai: Bot,
  transcript: FileText,
  sessions: MessagesSquare,
  requirements: ListChecks,
  settings: Settings,
  route: RouteIcon,
}

/** 全屏之后中间格有地方铺了：放开到 6 格，再多折成省略号，优先折掉贴近当前格那一侧。 */
const TRAIL_MAX_NODES = 6

function toVisibleTrail(trail: string[]): Array<{ kind: 'node'; path: string } | { kind: 'gap' }> {
  if (trail.length <= TRAIL_MAX_NODES) return trail.map((path) => ({ kind: 'node' as const, path }))
  return [{ kind: 'gap' as const }, ...trail.slice(-(TRAIL_MAX_NODES - 1)).map((path) => ({ kind: 'node' as const, path }))]
}

function Chip({ entry, tone }: { entry: RouteHistoryEntry; tone: 'current' | 'step' }) {
  const Icon = routeHistoryIconMap[entry.icon]
  return (
    <span className={`history-gesture-chip history-gesture-chip--${tone}`}>
      <Icon className="history-gesture-chip__icon" strokeWidth={1.75} />
      <span className="history-gesture-chip__label">{entry.label}</span>
    </span>
  )
}

function TargetGlyph({ entry }: { entry: RouteHistoryEntry }) {
  const Icon = routeHistoryIconMap[entry.icon]
  return <Icon className="history-gesture-stage__icon" strokeWidth={1.4} />
}

/**
 * 画圈确认后的全屏历史舞台：底部小卡片在快速滑动时看不清会落到哪一页，
 * 所以把落点放大到屏幕正中——大图标 + 页面名 + 真实 pathname，
 * 下面再铺「当前 → 中间格」的链路，滑一下就能判断去向，松手即跳转。
 * 链路先给真实历史，见底后按路由结构补未访问页面（见 lib/routeHistoryJump）。
 * 纯预览层：关闭命中测试，不参与指针交互。
 */
export function HistoryGestureStage({ preview, status }: { preview: HistoryGesturePreview | null; status: 'pending' | 'ready' | 'invalid' }) {
  const projects = useAppStore((s) => s.projects)
  const { t, getSettingsSectionLabel } = useI18n()

  const visuals = useMemo(() => {
    if (!preview) return null
    const options = { projects, t, settingsLabel: t('settings.title'), getSettingsSectionLabel }
    const paths = [preview.currentPath, ...(preview.targetPath ? [preview.targetPath] : []), ...preview.trail]
    const map = new Map<string, RouteHistoryEntry>()
    for (const path of new Set(paths)) map.set(path, describeRouteHistoryPath(path, options))
    return map
  }, [getSettingsSectionLabel, preview, projects, t])

  if (!preview || !visuals) return null

  const invalid = status === 'invalid'
  const targetEntry = preview.targetPath ? visuals.get(preview.targetPath) : undefined
  const currentEntry = visuals.get(preview.currentPath)

  const badgeKey =
    preview.steps > 0 ? (preview.direction === 'back' ? 'common.mouseGesture.historyBadgeBack' : 'common.mouseGesture.historyBadgeForward') : invalid ? (preview.direction === 'back' ? 'common.mouseGesture.historyBadgeNoneBack' : 'common.mouseGesture.historyBadgeNoneForward') : 'common.mouseGesture.historyBadgeScrub'
  const stepLabel = preview.steps > 0 ? t(badgeKey, { count: preview.steps }) : t(badgeKey)
  const Arrow = preview.direction === 'back' ? MoveLeft : MoveRight

  const steps: ReactNode[] = []
  for (const item of toVisibleTrail(preview.trail)) {
    if (item.kind === 'gap') {
      steps.push(
        <span key="gap" className="history-gesture-chip history-gesture-chip--gap">
          ⋯
        </span>,
      )
      continue
    }
    const entry = visuals.get(item.path)
    if (!entry) continue
    steps.push(
      <span key={item.path} className="history-gesture-chip-group">
        <span className="history-gesture-chip__link" />
        <Chip entry={entry} tone="step" />
      </span>,
    )
  }
  // 后退时整条翻转，让「左边＝更早」与指针方向一致。
  const rail = preview.direction === 'back' ? steps.slice().reverse() : steps

  return (
    <div className="history-gesture-stage" data-invalid={invalid ? 'true' : 'false'}>
      <div className="history-gesture-stage__scrim" />

      <div className="history-gesture-stage__panel">
        <span className="history-gesture-stage__badge">
          {targetEntry ? <Arrow className="history-gesture-stage__badge-icon" strokeWidth={2.2} /> : null}
          {stepLabel}
        </span>

        {targetEntry ? (
          <div className="history-gesture-stage__target">
            <span className="history-gesture-stage__kicker">{t('common.mouseGesture.historyStageTargetKicker')}</span>
            <span className="history-gesture-stage__icon-ring">
              <TargetGlyph entry={targetEntry} />
            </span>
            <span className="history-gesture-stage__title">{targetEntry.label}</span>
            <code className="history-gesture-stage__path">{targetEntry.path}</code>
            <span className="history-gesture-stage__caption">{t(preview.targetAction === 'homeDefault' || preview.targetPath === '/' ? 'common.mouseGesture.historyTargetHomeCaption' : preview.preload ? 'common.mouseGesture.historyTargetPreloadCaption' : 'common.mouseGesture.historyTargetCaption')}</span>
          </div>
        ) : (
          <div className="history-gesture-stage__void">{t(invalid ? (preview.direction === 'back' ? 'common.mouseGesture.invalidNoHistoryBack' : 'common.mouseGesture.invalidNoHistoryForward') : 'common.mouseGesture.historyStagePendingKicker')}</div>
        )}

        {currentEntry ? (
          <div className="history-gesture-stage__rail">
            <Chip entry={currentEntry} tone="current" />
            {rail}
          </div>
        ) : null}
      </div>
    </div>
  )
}
