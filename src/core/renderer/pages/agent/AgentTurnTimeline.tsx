import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { LocalAgentErrorCode, LocalAgentRunStatus } from '../../../shared/localAgent/types'
import { useI18n } from '../../i18n'
import { fileNameFromRelativePath } from '../../lib/projectPaths'
import type { AgentTurnChangedFile } from './agent.turnChanges'

/** 该轮失败信息：只在本轮失败时有值，用于在对话流中就地渲染失败卡。 */
export type AgentTurnFailure = {
  status: LocalAgentRunStatus
  error: string | null
  errorCode?: LocalAgentErrorCode
  retryAttempts?: number
  step: number
  changeCount: number
  /** 这轮从未拿到模型响应：这条用户消息不会进入后续对话上下文。 */
  notDelivered?: boolean
}

export type AgentTurnTimelineItem = {
  /** 轮次唯一 key（run id）。 */
  id: string
  /** 该轮用户消息的 message id：点卡片/刻度时滚到这里。 */
  anchorMessageId: string
  /** 用户诉求。 */
  title: string
  /** 该轮最后一次助手正文的摘要。 */
  excerpt: string
  /** 本轮改动文件：预览卡列表与对话流末尾的大卡片同源。 */
  changes: AgentTurnChangedFile[]
  status: LocalAgentRunStatus
  /** 本轮耗时（毫秒）；未结束为 null。 */
  durationMs: number | null
  /** 模型调用次数（usage.calls，缺失时按助手消息数估算）。 */
  modelCalls: number
  /** 失败详情（含分类与自动重试次数）；非失败轮次为空。 */
  failure?: AgentTurnFailure
}

type AgentTurnTimelineProps = {
  items: AgentTurnTimelineItem[]
  /** 跳到该轮用户消息。 */
  onLocate: (anchorMessageId: string) => void
  /** 打开改动文件（右栏预览）。 */
  onOpenFile: (relativePath: string) => void
  /** 右 rail 折叠时让开 72px 折叠轨（展开按钮所在列）。 */
  railCollapsed?: boolean
}

const MAX_MARKERS = 24
const HIDE_DELAY_MS = 160
const COLLAPSED_RAIL_WIDTH = 72

/** 对话右缘的轮次时间线：悬停/点击出预览卡，快速定位某一轮与它改过的文件。 */
export function AgentTurnTimeline({ items, onLocate, onOpenFile, railCollapsed = false }: AgentTurnTimelineProps) {
  const { t } = useI18n()
  const [activeId, setActiveId] = useState<string | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const markers = useMemo(() => items.slice(-MAX_MARKERS), [items])
  const active = activeId ? (markers.find((item) => item.id === activeId) ?? null) : null

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const scheduleHide = useCallback(() => {
    cancelHide()
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      setActiveId(null)
    }, HIDE_DELAY_MS)
  }, [cancelHide])

  useEffect(
    () => () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
    },
    [],
  )

  if (markers.length === 0) return null

  return (
    <div className="pointer-events-none absolute inset-y-0 z-20 flex flex-col items-center justify-center" style={{ right: `calc(var(--scrollbar-size) + 4px${railCollapsed ? ` + ${COLLAPSED_RAIL_WIDTH}px` : ''})` }} onMouseLeave={scheduleHide}>
      {/* 刻度之间补满命中区：按钮带纵向 padding、丢弃列间距，放到两个刻度中间也命中最近的那个。 */}
      <div className="flex flex-col items-end">
        {markers.map((item) => {
          const isActive = item.id === activeId
          const idleTone =
            item.status === 'failed'
              ? 'bg-[color:var(--color-destructive)]/55 group-hover:bg-[color:var(--color-destructive)]'
              : item.status === 'running' || item.status === 'waiting-approval'
                ? 'bg-[color:var(--color-primary)]/55 group-hover:bg-[color:var(--color-primary)]'
                : 'bg-[color:var(--color-border)] group-hover:bg-[color:var(--color-muted-foreground)]'
          return (
            <button
              key={item.id}
              type="button"
              aria-label={item.title}
              onMouseEnter={() => {
                cancelHide()
                setActiveId(item.id)
              }}
              onFocus={() => {
                cancelHide()
                setActiveId(item.id)
              }}
              onClick={(event) => {
                cancelHide()
                setActiveId(null)
                // 鼠标点击后主动失焦：窗口最小化再恢复会重新对已聚焦元素触发 focus，导致预览卡被再次弹出。
                if (event.detail > 0) event.currentTarget.blur()
                onLocate(item.anchorMessageId)
              }}
              className="group pointer-events-auto flex h-3.5 w-6 items-center justify-end"
            >
              <span className={`block h-[6px] rounded-full transition-all ${isActive ? 'w-6 bg-[color:var(--color-primary)]' : `w-4 ${idleTone} group-hover:w-5`}`} />
            </button>
          )
        })}
      </div>

      {active ? (
        <div
          className="pointer-events-auto absolute right-full top-1/2 mr-2 w-[420px] max-w-[calc(100vw-64px)] -translate-y-1/2 overflow-hidden rounded-[18px] border border-[color:var(--color-border)] bg-[color:var(--color-popover)]/96 shadow-[var(--shadow-popover)] backdrop-blur-[22px]"
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
        >
          <button
            type="button"
            title={t('localAgent.timeline.locate')}
            onClick={() => {
              cancelHide()
              setActiveId(null)
              onLocate(active.anchorMessageId)
            }}
            className="block w-full px-4 pb-2 pt-3.5 text-left transition-colors hover:bg-[color:var(--color-accent)]/30"
          >
            <p className="line-clamp-2 text-sm font-semibold leading-snug text-[color:var(--color-foreground)]">{active.title}</p>
            {active.excerpt ? <p className="mt-1 line-clamp-5 whitespace-pre-wrap break-words text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{active.excerpt}</p> : null}
          </button>

          {active.changes.length > 0 ? (
            <div className="border-t border-[color:var(--color-border)]/60 px-1.5 py-1.5">
              {active.changes.slice(0, 6).map((change) => (
                <button key={change.path} type="button" onClick={() => onOpenFile(change.path)} title={change.path} className="flex w-full items-center gap-2 rounded-[10px] px-2 py-1.5 text-left transition-colors hover:bg-[color:var(--color-accent)]">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)]">{fileNameFromRelativePath(change.path)}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-success)]">+{change.added}</span>
                  <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-destructive)]">-{change.removed}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="border-t border-[color:var(--color-border)]/60 px-4 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.timeline.noChanges')}</p>
          )}
        </div>
      ) : null}
    </div>
  )
}
