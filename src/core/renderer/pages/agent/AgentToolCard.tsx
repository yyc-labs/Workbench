import { AppWindow, ArrowDown, Bot, Camera, ChevronDown, ChevronRight, ChevronsUpDown, FileCode2, FileText, FolderTree, Globe, Hand, Image, Keyboard, ListTodo, ListTree, Loader2, MousePointerClick, PencilLine, Play, ScrollText, Search, Square, Terminal, Timer, Type, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { LocalAgentSubagentTranscript, LocalAgentToolInfo, LocalAgentToolParam } from '../../../shared/localAgent/types'
import { FileIcon } from '../../components/FileIcon'
import { Collapse } from '../../components/ui/collapse'
import { useNowTicker } from '../../hooks/useNowTicker'
import { useI18n } from '../../i18n'
import { AgentImageLightbox } from './AgentImageLightbox'
import { localAgentToolStatusKey } from './agent.ui'

/** 运行超过这个时长仍没有结果时，提示可去右栏看实时 shell。 */
const SHELL_HINT_THRESHOLD_MS = 10_000

const TOOL_ICONS = {
  list_files: FolderTree,
  read_file: FileText,
  read_image: Image,
  search_text: Search,
  write_file: PencilLine,
  edit_file: PencilLine,
  replace_in_file: PencilLine,
  patch_file: PencilLine,
  run_command: Terminal,
  run_subagent: Bot,
  update_plan: ListTodo,
  app_manage_run_task: ListTree,
  app_list_run_tasks: ListTree,
  app_start_run_task: Play,
  app_stop_run_task: Square,
  app_get_run_task_output: ScrollText,
  browser_navigate: Globe,
  browser_open_file: FileCode2,
  browser_snapshot: ListTree,
  browser_click: MousePointerClick,
  browser_type: Type,
  browser_press_key: Keyboard,
  browser_select_option: ChevronsUpDown,
  browser_hover: Hand,
  browser_scroll: ArrowDown,
  browser_wait_for: Timer,
  browser_screenshot: Camera,
  browser_tabs: AppWindow,
  browser_close: X,
} as const

function toolIcon(name: string) {
  return TOOL_ICONS[name as keyof typeof TOOL_ICONS] ?? PencilLine
}

/** 文件类工具：图标圆圈内直接显示目标文件的类型图标，比统一 PencilLine 更好认。 */
const FILE_PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'replace_in_file', 'patch_file', 'read_image'])

/** 会产生图片的工具：运行时先占好固定尺寸的图位，图片到位后卡片高度不变。 */
const IMAGE_TOOLS = new Set(['read_image', 'browser_screenshot'])

function statusColor(status: LocalAgentToolInfo['status']): string {
  switch (status) {
    case 'success':
      return 'text-[color:var(--color-success)]'
    case 'failed':
      return 'text-[color:var(--color-destructive)]'
    case 'rejected':
      return 'text-[color:var(--color-warning)]'
    case 'waiting-approval':
      return 'text-[color:var(--color-warning)]'
    default:
      return 'text-[color:var(--color-muted-foreground)]'
  }
}

/** 亚秒级工具（文件读写）显示毫秒，避免一律显示 0.0s。 */
function formatToolDuration(durationMs: number): string {
  if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`
  return `${Math.floor(durationMs / 60_000)}m ${Math.round((durationMs % 60_000) / 1000)}s`
}

/** 工具产出的图片（截图/read_image）：固定尺寸缩略图，点击后用现有灯箱看大图。 */
function ToolImageThumb({ tool }: { tool: LocalAgentToolInfo }) {
  const { t } = useI18n()
  const [src, setSrc] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!tool.imagePath) return
    let cancelled = false
    void window.electronAPI
      .readLocalImageAsDataUrl(tool.imagePath)
      .then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [tool.imagePath])
  // 固定尺寸的图位：运行中先占位，图片到达后尺寸不变，卡片高度也就不会跳。
  const frameClassName = 'flex h-[120px] w-[200px] items-center justify-center overflow-hidden rounded-[10px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/30'
  const label = tool.imageLabel ?? t('localAgent.viewImage')
  if (!src) {
    return (
      <div className={frameClassName} aria-hidden="true">
        <Image className="h-4 w-4 text-[color:var(--color-muted-foreground)]" strokeWidth={1.6} />
      </div>
    )
  }
  return (
    <>
      <button type="button" className={`${frameClassName} cursor-zoom-in`} onClick={() => setOpen(true)} title={t('localAgent.viewImage')} aria-label={t('localAgent.viewImage')}>
        <img src={src} alt={label} className="h-full w-full object-contain" draggable={false} />
      </button>
      <AgentImageLightbox preview={open ? { src, name: label } : null} onClose={() => setOpen(false)} />
    </>
  )
}

/** 工具调用的关键参数：单行小字，参数名淡、值实。行高与截断由外层固定槽位控制，卡片因此高度恒定。 */
function ToolParamLine({ params }: { params: LocalAgentToolParam[] }) {
  return (
    <span className="font-mono">
      {params.map((param, index) => (
        <span key={param.name}>
          {index > 0 ? <span className="px-0.5 opacity-40">·</span> : null}
          <span className="opacity-60">{param.name}</span> <span className="text-[color:var(--color-foreground)]/80">{param.value}</span>
        </span>
      ))}
    </span>
  )
}

/** 子 Agent 轨迹：按需读取落盘文件，只做只读时间线，不进入模型上下文。 */
function SubagentTrace({ path }: { path: string }) {
  const { t } = useI18n()
  const [transcript, setTranscript] = useState<LocalAgentSubagentTranscript | null>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void window.electronAPI
      .readLocalAgentSubagentTranscript(path)
      .then((value) => {
        if (!cancelled) {
          setTranscript(value)
          setLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [path])
  if (loading) return <p className="border-t border-[color:var(--color-border)] px-3 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceLoading')}</p>
  if (!transcript || transcript.messages.length === 0) return <p className="border-t border-[color:var(--color-border)] px-3 py-2 text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceEmpty')}</p>
  const steps = transcript.messages.filter((message) => message.role !== 'user').length
  return (
    <div className="border-t border-[color:var(--color-border)] px-3 py-2">
      <div className="mb-1.5 flex items-center gap-2 text-[11px] font-medium text-[color:var(--color-foreground)]">
        <span>{t('localAgent.subagent.traceTitle')}</span>
        <span className="text-[10px] font-normal tabular-nums text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceSteps', { count: String(steps) })}</span>
      </div>
      <div className="max-h-[320px] space-y-1 overflow-auto">
        {transcript.messages
          .filter((message) => message.role !== 'user')
          .map((message) => (
            <div key={message.id} className="text-[11px] leading-5">
              {message.tool ? (
                <div className="flex min-w-0 items-center gap-2 text-[color:var(--color-muted-foreground)]">
                  <span className="shrink-0 font-mono">{message.tool.name}</span>
                  <span className="shrink-0 text-[10px]">{t(localAgentToolStatusKey(message.tool.status))}</span>
                  <span className="min-w-0 flex-1 truncate">{message.tool.summary ?? message.tool.target ?? ''}</span>
                </div>
              ) : message.content.trim() ? (
                <p className={`line-clamp-4 whitespace-pre-wrap ${message.role === 'assistant' ? 'text-[color:var(--color-foreground)]/85' : 'text-[color:var(--color-muted-foreground)]'}`}>{message.content}</p>
              ) : null}
            </div>
          ))}
      </div>
    </div>
  )
}

export function AgentToolCard({ tool, startedAt, flat = false }: { tool: LocalAgentToolInfo; startedAt?: number; flat?: boolean }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  const Icon = toolIcon(tool.name)
  const hasDetail = Boolean(tool.detail) || Boolean(tool.subagent?.transcriptPath)
  // 运行中的卡没有 durationMs：按消息创建时间本地走表，让用户知道已经跑了多久。
  const ticking = tool.status === 'running' && startedAt !== undefined
  // 走表统一由共享 ticker 驱动：几十张卡共用同一个 250ms 定时器，不再每卡一个。
  const now = useNowTicker(ticking)
  const elapsedMs = typeof tool.durationMs === 'number' ? tool.durationMs : ticking ? Math.max(0, now - (startedAt ?? now)) : null
  // 命令长时间没结束时给一个轻提示入口：不自动展开，用户点了才切到右栏 Shell。
  // 提示内联在首行，命令结束时不会因为少了一整行把卡片压矮。
  const showShellHint = tool.name === 'run_command' && tool.status === 'running' && (elapsedMs ?? 0) >= SHELL_HINT_THRESHOLD_MS
  return (
    <div className={flat ? 'rounded-[12px] bg-[color:var(--color-accent)]/30' : 'rounded-[16px] border border-[color:var(--color-border)] bg-[color:var(--color-card)]/60'}>
      <button type="button" className={`flex w-full gap-2 px-3 py-2 text-left ${tool.name === 'run_subagent' ? 'items-start' : 'items-center'}`} onClick={() => hasDetail && setExpanded((current) => !current)} aria-expanded={hasDetail ? expanded : undefined}>
        <span className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--color-accent)]/70 text-[color:var(--color-foreground)]${tool.name === 'run_subagent' ? ' mt-0.5' : ''}`}>
          {FILE_PATH_TOOLS.has(tool.name) && tool.target ? <FileIcon path={tool.target} className="h-4 w-4" /> : <Icon className="h-3.5 w-3.5" strokeWidth={1.8} />}
        </span>
        <span className="min-w-0 flex-1">
          {tool.name === 'run_subagent' ? (
            <>
              <span className="flex items-center gap-2 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">
                <span className="shrink-0 tracking-wide">{t('localAgent.subagent.cardLabel')}</span>
                {tool.status === 'running' ? <Loader2 className="h-3 w-3 shrink-0 animate-spin" strokeWidth={1.8} /> : null}
                <span className={`shrink-0 ${statusColor(tool.status)}`}>{t(localAgentToolStatusKey(tool.status))}</span>
                {tool.subagent ? <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px tabular-nums">{t('localAgent.subagent.traceSteps', { count: String(tool.subagent.steps) })}</span> : null}
              </span>
              <span className="mt-1 block h-[18px] truncate text-[12px] leading-[18px] text-[color:var(--color-foreground)]">{tool.target ?? tool.detail ?? ''}</span>
              {/* 状态行同样常驻固定高度：运行中显示当前子工具，结束后显示结果摘要，卡片不被撞高。 */}
              <span className="mt-0.5 flex h-[18px] items-center gap-1 overflow-hidden text-[11px] leading-[18px] text-[color:var(--color-muted-foreground)]">
                {tool.detail && tool.status !== 'running' ? (
                  <>
                    <span className={`shrink-0 ${statusColor(tool.status)}`}>{tool.status === 'success' ? '✓' : '!'}</span>
                    <span className="min-w-0 truncate">{tool.detail}</span>
                  </>
                ) : tool.subagent?.status === 'running' && tool.subagent.currentTool ? (
                  <span className="min-w-0 truncate">{t('localAgent.subagent.currentTool', { tool: tool.subagent.currentTool })}</span>
                ) : null}
              </span>
            </>
          ) : (
            <>
              <span className="flex items-center gap-2 text-xs font-medium text-[color:var(--color-foreground)]">
                <span className="min-w-0 truncate">{t(`localAgent.tools.${tool.name}.title`)}</span>
                {tool.status === 'running' ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} /> : null}
                <span className={`shrink-0 text-[10px] ${statusColor(tool.status)}`}>{t(localAgentToolStatusKey(tool.status))}</span>
                {tool.shell ? <span className="shrink-0 rounded-full bg-[color:var(--color-accent)] px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)]">{tool.shell}</span> : null}
                {tool.exitCode !== undefined && tool.exitCode !== null ? <span className="shrink-0 text-[10px] text-[color:var(--color-muted-foreground)]">exit {tool.exitCode}</span> : null}
              </span>
              {/* 参数/目标也固定占一行：运行中和完成后卡片高度完全一致，不会因为参数陆续到达而长高。 */}
              <span className="mt-0.5 block h-4 truncate text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{tool.params?.length ? <ToolParamLine params={tool.params} /> : tool.target ? <span className="font-mono">{tool.target}</span> : null}</span>
              {/* 摘要常驻一行：summary 往往跑完才有，预留占位后卡片在「运行中 → 完成」时不会被撑高。 */}
              <span className="mt-0.5 block h-4 truncate text-[11px] leading-4 text-[color:var(--color-muted-foreground)]">{tool.summary ?? ''}</span>
            </>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-[10px] text-[color:var(--color-muted-foreground)]">
          {showShellHint ? (
            // biome-ignore lint/a11y/useSemanticElements: 内联提示嵌在卡片头部按钮里，不能再套一层 button；已补 role/tabIndex/回车
            <span
              role="button"
              tabIndex={0}
              title={t('localAgent.viewShellHint', { seconds: String(SHELL_HINT_THRESHOLD_MS / 1000) })}
              className="inline-flex items-center gap-1 rounded-full bg-[color:var(--color-accent)]/60 px-1.5 py-px text-[10px] text-[color:var(--color-muted-foreground)] transition-colors hover:text-[color:var(--color-foreground)]"
              onClick={(event) => {
                event.stopPropagation()
                window.dispatchEvent(new CustomEvent('app:open-agent-shell-rail'))
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                event.stopPropagation()
                window.dispatchEvent(new CustomEvent('app:open-agent-shell-rail'))
              }}
            >
              <Terminal className="h-3 w-3" />
              <span>{t('localAgent.viewShell')}</span>
            </span>
          ) : null}
          {elapsedMs !== null ? <span className={`tabular-nums${ticking ? ' text-[color:var(--color-primary)]' : ''}`}>{formatToolDuration(elapsedMs)}</span> : null}
          {hasDetail ? expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" /> : null}
        </span>
      </button>
      {tool.imagePath || IMAGE_TOOLS.has(tool.name) ? (
        <div className="px-3 pb-2">
          <ToolImageThumb tool={tool} />
        </div>
      ) : null}
      <Collapse open={expanded}>
        {tool.name === 'run_subagent' ? (
          <div>
            {tool.detail ? (
              <section className="border-t border-[color:var(--color-border)] px-3 py-2">
                <div className="mb-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceReport')}</div>
                <div className="max-h-[320px] overflow-auto overscroll-contain whitespace-pre-wrap break-words text-[12px] leading-5 text-[color:var(--color-foreground)]">{tool.detail}</div>
              </section>
            ) : null}
            {tool.subagent?.transcriptPath ? <SubagentTrace path={tool.subagent.transcriptPath} /> : null}
            {tool.target ? (
              <section className="border-t border-[color:var(--color-border)] px-3 py-2">
                <div className="mb-1 text-[10px] font-medium text-[color:var(--color-muted-foreground)]">{t('localAgent.subagent.traceGoal')}</div>
                <div className="max-h-[160px] overflow-auto overscroll-contain whitespace-pre-wrap break-words text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{tool.target}</div>
              </section>
            ) : null}
          </div>
        ) : tool.detail ? (
          <pre className="max-h-[420px] overflow-auto border-t border-[color:var(--color-border)] px-3 py-2 font-mono text-[11px] leading-5 text-[color:var(--color-foreground)] whitespace-pre-wrap">{tool.detail}</pre>
        ) : null}
      </Collapse>
    </div>
  )
}
