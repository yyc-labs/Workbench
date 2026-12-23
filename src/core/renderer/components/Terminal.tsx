import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { type ILink, type ITheme, Terminal as XTerm } from '@xterm/xterm'
import { memo, type DragEvent as ReactDragEvent, useEffect, useRef, useState } from 'react'
import { useEffectiveTheme } from '../hooks/useEffectiveTheme'
import { useTerminalThemePreference } from '../hooks/useTerminalThemePreference'
import { useI18n } from '../i18n'
import { installTerminalCapabilityReplies } from '../lib/terminalCapabilityReplies'
import { extractTerminalLinks } from '../lib/terminalLinks'
import { formatTerminalPathInput } from '../lib/terminalPathInput'
import { normalizeTerminalFontSize, readTerminalFontSize, readTerminalThemePreference, resolveTerminalThemeMode, saveTerminalFontSize, TERMINAL_FONT_SIZE_STEP, type TerminalThemePreference } from '../lib/terminalPreferences'
import { TERMINAL_FONT_METRICS } from '../lib/terminalViewportSize'
import '@xterm/xterm/css/xterm.css'
import { isProjectPathDragActive, PROJECT_PATH_DRAG_MIME, readProjectPathsFromDataTransfer } from '../pages/code/code.treeDrag'
import { useAppStore } from '../stores/appStore'

interface TerminalProps {
  projectId: string
  variant?: 'default' | 'soft'
  /** 项目根路径：文件树拖入时用于拼绝对路径；缺省禁用文件拖入。 */
  projectRoot?: string
  /**
   * 是否驱动 pty 尺寸（默认 true）。同一进程被两处视图同时挂载时（代码页页内终端 + Ctrl+J 浮层），
   * 只让当前可见的浮层视图驱动尺寸，另一处视图保持输出/输入镜像，避免两边 cols/rows 互相抢写。
   */
  resizeEnabled?: boolean
}

const LIGHT_THEME: ITheme = {
  // 基础颜色：温和的中性灰白
  background: '#f4f5f3',
  foreground: '#343a40',

  // 光标与选区：低饱和蓝灰
  cursor: '#6686a6',
  cursorAccent: '#f4f5f3',
  selectionBackground: 'rgba(102,134,166,0.18)',

  // ANSI 标准色
  black: '#626b73',
  red: '#bd6868',
  green: '#54836b',
  yellow: '#a27c42',
  blue: '#547ba3',
  magenta: '#92729b',
  cyan: '#52868c',
  white: '#343a40',

  // ANSI 高亮色
  brightBlack: '#92999e',
  brightRed: '#cc7c7c',
  brightGreen: '#6d987e',
  brightYellow: '#b8955c',
  brightBlue: '#7295b7',
  brightMagenta: '#a487ad',
  brightCyan: '#70a0a3',
  brightWhite: '#4a5158',
}

const DARK_THEME: ITheme = {
  background: '#232326',
  foreground: '#e5e5ea',
  cursor: '#0a84ff',
  cursorAccent: '#232326',
  selectionBackground: 'rgba(255,255,255,0.08)',
  black: '#636366',
  red: '#ff8a85',
  green: '#76d6a2',
  yellow: '#ffd166',
  blue: '#7cb8ff',
  magenta: '#d2b8ef',
  cyan: '#91d7df',
  white: '#d1d1d6',
  brightBlack: '#8e8e93',
  brightRed: '#ffaaa6',
  brightGreen: '#94e5b9',
  brightYellow: '#ffe08f',
  brightBlue: '#a2ccff',
  brightMagenta: '#dfc9f5',
  brightCyan: '#ace3e9',
  brightWhite: '#f5f5f7',
}

const DARK_SOFT_THEME: ITheme = {
  ...DARK_THEME,
  background: '#1f2126',
  cursorAccent: '#1f2126',
}

const XTERM_SCROLLBACK_LINES = 200

/**
 * 回放只写尾部：面板是「看一眼」语义，长历史应去日志文件（设置 → 日志）。
 * 从换行边界切入，避免把半行/半个转义序列写进 xterm 造成花屏。
 */
const REPLAY_TAIL_CHARS = 30_000

function replayTail(text: string): string {
  if (text.length <= REPLAY_TAIL_CHARS) return text
  const tail = text.slice(text.length - REPLAY_TAIL_CHARS)
  const firstBreak = tail.search(/[\r\n]/)
  return firstBreak >= 0 ? tail.slice(firstBreak + 1) : tail
}

function resolveTerminalTheme(theme: 'light' | 'dark', variant: 'default' | 'soft'): ITheme {
  if (theme === 'light') return LIGHT_THEME
  return variant === 'soft' ? DARK_SOFT_THEME : DARK_THEME
}

function resolveTerminalVisual(appTheme: 'light' | 'dark', variant: 'default' | 'soft', preference: TerminalThemePreference) {
  const mode = resolveTerminalThemeMode(preference, appTheme)
  return {
    mode,
    theme: resolveTerminalTheme(mode, variant),
    minimumContrastRatio: mode === 'light' ? 4.5 : 1,
  }
}

function hasProjectPathDragPayload(dataTransfer: DataTransfer | null): boolean {
  if (isProjectPathDragActive()) return true
  if (!dataTransfer) return false
  try {
    return Array.from(dataTransfer.types ?? []).includes(PROJECT_PATH_DRAG_MIME) || Boolean(dataTransfer.getData(PROJECT_PATH_DRAG_MIME))
  } catch {
    return false
  }
}

export const Terminal = memo(function Terminal({ projectId, variant = 'default', projectRoot, resizeEnabled = true }: TerminalProps) {
  const { t } = useI18n()
  const containerRef = useRef<HTMLDivElement>(null)
  const xtermRef = useRef<XTerm | null>(null)
  const projectIdRef = useRef(projectId)
  projectIdRef.current = projectId
  const projectRootRef = useRef(projectRoot)
  projectRootRef.current = projectRoot
  const resizeEnabledRef = useRef(resizeEnabled)
  resizeEnabledRef.current = resizeEnabled
  const sendInput = useAppStore((s) => s.sendInput)
  const effectiveTheme = useEffectiveTheme()
  const [themePreference] = useTerminalThemePreference()
  const [dropActive, setDropActive] = useState(false)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const initialVisual = resolveTerminalVisual(effectiveTheme, variant, readTerminalThemePreference())
    const term = new XTerm({
      // rendererType: 'canvas',
      cursorBlink: true,
      // 字体规格与 lib/terminalViewportSize.ts 单一事实源：
      // 该文件按同规格预测面板视口尺寸，供 pty 启动时使用，两侧漂移会引入尺寸差。
      fontSize: readTerminalFontSize(),
      lineHeight: TERMINAL_FONT_METRICS.lineHeight,
      letterSpacing: TERMINAL_FONT_METRICS.letterSpacing,
      fontWeight: 450,
      fontWeightBold: 650,
      fontFamily: TERMINAL_FONT_METRICS.fontFamily,
      allowProposedApi: true,
      convertEol: true,
      // 右键直接粘贴（Windows 终端习惯），不让 xterm 抢占右键去选词。
      rightClickSelectsWord: false,
      macOptionIsMeta: true,
      scrollback: XTERM_SCROLLBACK_LINES,
      // 浅色终端下 CLI 常输出假设深色底的前景色（truecolor / 256 色近白），
      // 按 xterm 的最小对比度算法自动压暗到可读，不改主题本身。
      minimumContrastRatio: initialVisual.minimumContrastRatio,
      theme: initialVisual.theme,
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)

    // Unicode 11 宽度表：让 emoji/新符号的列宽与现代 CLI 的判定一致，减少混排错位。
    // 加载失败时沿用 xterm 默认表，不影响终端基本工作。
    try {
      const unicode11 = new Unicode11Addon()
      term.loadAddon(unicode11)
      if (term.unicode?.versions.includes('11')) {
        term.unicode.activeVersion = '11'
      }
    } catch (err) {
      console.warn('[terminal] unicode11 addon 不可用，沿用默认 Unicode 版本', err)
    }

    term.open(container)
    container.style.backgroundColor = initialVisual.theme.background ?? ''
    // 先按容器实际宽度同步 fit 再写输出：open 后默认 80 列，长路径 prompt 会先换行，
    // 等 fit 生效才回流成一行（可见的分行闪烁）。
    fitAddon.fit()
    term.focus()

    const existingOutput = useAppStore.getState().terminalOutputs[projectId]
    if (existingOutput) {
      term.write(replayTail(existingOutput))
    } else {
      // term.writeln('Starting Claude...\r\n')
    }

    term.onData((data: string) => {
      sendInput(projectIdRef.current, data)
    })

    // XTVERSION 应答：xterm 6.0.0 不内置，补上避免 CLI 因探测不到终端型号而降级。
    // 颜色类查询（OSC 4/10/11/12）xterm 已内置且色值随 theme 实时更新，不重复注册。
    const capabilityReplies = installTerminalCapabilityReplies(term, (data) => {
      sendInput(projectIdRef.current, data)
    })

    // Ctrl/Meta+点击打开 http(s) 链接（registerLinkProvider 为 xterm 稳定 API，无需 addon-web-links）。
    // 坐标约定（xterm 内部 Linkifier2）：bufferLineNumber 与 range.y 均为 1-based 绝对缓冲行，
    // range.x 为 1-based 列；行内容按 0-based 取（getLine(y-1)）。
    term.registerLinkProvider({
      provideLinks(bufferLineNumber, callback) {
        const line = term.buffer.active.getLine(bufferLineNumber - 1)
        if (!line) {
          callback(undefined)
          return
        }
        const matches = extractTerminalLinks(line.translateToString(true))
        if (matches.length === 0) {
          callback(undefined)
          return
        }
        const links: ILink[] = matches.map((match) => ({
          text: match.text,
          range: {
            start: { x: match.start + 1, y: bufferLineNumber },
            end: { x: match.end, y: bufferLineNumber },
          },
          activate: (event: MouseEvent) => {
            // 仅响应 Ctrl/Command+点击；裸点击保持终端既有行为（光标定位/选区）。
            if (!event.ctrlKey && !event.metaKey) return
            void window.electronAPI.openExternal(match.text)
          },
        }))
        callback(links)
      },
    })

    // Clipboard: Ctrl+Shift+C copy, Ctrl+Shift+V paste (zero-dependency)
    term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey) {
        if (e.code === 'KeyC') {
          const selection = term.getSelection()
          if (selection) {
            navigator.clipboard.writeText(selection)
          }
          return false
        }
        if (e.code === 'KeyV') {
          navigator.clipboard.readText().then((text) => {
            sendInput(projectIdRef.current, text)
          })
          return false
        }
        if (e.code === 'KeyA' && e.type === 'keydown') {
          term.selectAll()
          const selection = term.getSelection()
          if (selection) navigator.clipboard.writeText(selection)
          return false
        }
      }
      // Ctrl+C（无 Shift/Alt）：有选区 = 复制（Windows 终端习惯，不再把 SIGINT 当「暂停」）；
      // 无选区 = 透传 xterm 默认 \x03，中断前台命令（交互 shell 下会话存活，见 runner.startInteractive）。
      // 注意：该处理器在 keydown/keypress/keyup 都会调用，只在 keydown 生效。
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'KeyC' && e.type === 'keydown') {
        const selection = term.getSelection()
        if (selection) {
          navigator.clipboard.writeText(selection)
          return false
        }
      }
      return true
    })

    // 右键直接粘贴：拦掉系统菜单，把剪贴板内容按 bracketed paste 写进 pty。
    // .xterm 已在全局选区菜单的排除列表里，这里不会和"选中文字右键复制"冲突；
    // 复制仍走 Ctrl+Shift+C / Ctrl+C（有选区）。
    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault()
      void navigator.clipboard
        .readText()
        .then((text) => {
          if (!text || !xtermRef.current) return
          xtermRef.current.paste(text)
          xtermRef.current.focus()
        })
        .catch(() => {
          // 剪贴板不可读（权限/非安全上下文）时静默降级，右键不报错。
        })
    }
    container.addEventListener('contextmenu', handleContextMenu)

    // ── pty 尺寸对齐 ──────────────────────────────────────────────
    // 首帧 fit 早于 onResize 注册，pty 尺寸只能依赖启动预测；预测与实际不一致时
    // （面板隐藏时启动、列表宽度改变等）不会再有补发，TUI 会按旧列数绘制并让光标错位。
    // 这里主动按当前 cols/rows 对齐，并在 pty 尚未注册时重试（最多约 2s）。
    let ptySyncDisposed = false
    let ptySyncAttempts = 0
    let ptySyncTimer: number | undefined
    const syncPtySize = () => {
      if (ptySyncDisposed) return
      window.clearTimeout(ptySyncTimer)
      // 另一处视图正在驱动该 pty 的尺寸：本视图只做画面/输入镜像，恢复驱动时再对齐。
      if (!resizeEnabledRef.current) return
      const scheduleRetry = () => {
        if (ptySyncDisposed || ptySyncAttempts >= 8) return
        ptySyncAttempts += 1
        ptySyncTimer = window.setTimeout(syncPtySize, 250)
      }
      void window.electronAPI
        .resizeTerminal(projectIdRef.current, term.cols, term.rows)
        .then((applied) => {
          if (ptySyncDisposed) return
          if (applied) {
            ptySyncAttempts = 0
            return
          }
          scheduleRetry()
        })
        .catch(scheduleRetry)
    }
    term.onResize(() => syncPtySize())
    syncPtySize()

    xtermRef.current = term

    // ── Fit：按帧合并后立即回流（拖分隔线/停靠时文字即时换行，不再等 80ms 防抖）──
    let fitFrame = 0
    const scheduleFit = () => {
      if (fitFrame) return
      fitFrame = requestAnimationFrame(() => {
        fitFrame = 0
        fitAddon.fit()
      })
    }

    scheduleFit()

    // Ctrl+滚轮缩放终端字号（独立于页面缩放），持久化到 localStorage；
    // 捕获阶段拦截，避免 xterm 在 Ctrl 按下时先吃掉滚轮去滚回滚缓冲。
    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      event.stopPropagation()
      if (event.deltaY === 0) return
      const current = normalizeTerminalFontSize(term.options.fontSize ?? TERMINAL_FONT_METRICS.fontSize)
      const delta = event.deltaY < 0 ? TERMINAL_FONT_SIZE_STEP : -TERMINAL_FONT_SIZE_STEP
      const next = normalizeTerminalFontSize(current + delta)
      if (next === current) return
      term.options.fontSize = next
      saveTerminalFontSize(next)
      fitAddon.fit()
      scheduleFit()
    }
    container.addEventListener('wheel', handleWheel, { passive: false, capture: true })

    const observer = new ResizeObserver(() => {
      scheduleFit()
    })
    observer.observe(container)

    return () => {
      ptySyncDisposed = true
      window.clearTimeout(ptySyncTimer)
      if (fitFrame) cancelAnimationFrame(fitFrame)
      observer.disconnect()
      container.removeEventListener('wheel', handleWheel, true)
      container.removeEventListener('contextmenu', handleContextMenu)
      capabilityReplies.dispose()
      term.dispose()
      xtermRef.current = null
    }
  }, [projectId, sendInput])

  // 从「仅镜像」切回「驱动尺寸」时主动对齐 pty（期间容器可能缩放/字号变化，xterm 已按本地尺寸 fit）。
  useEffect(() => {
    if (!resizeEnabled) return
    const term = xtermRef.current
    if (!term) return
    let disposed = false
    let attempts = 0
    let timer: number | undefined
    const sync = () => {
      if (disposed || !resizeEnabledRef.current) return
      const retry = () => {
        if (disposed || attempts >= 8) return
        attempts += 1
        timer = window.setTimeout(sync, 250)
      }
      void window.electronAPI
        .resizeTerminal(projectIdRef.current, term.cols, term.rows)
        .then((applied) => {
          if (disposed) return
          if (applied) {
            attempts = 0
            return
          }
          retry()
        })
        .catch(retry)
    }
    sync()
    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [resizeEnabled])

  useEffect(() => {
    const { theme, minimumContrastRatio } = resolveTerminalVisual(effectiveTheme, variant, themePreference)
    if (xtermRef.current) {
      xtermRef.current.options.theme = { ...theme }
      xtermRef.current.options.minimumContrastRatio = minimumContrastRatio
    }
    if (containerRef.current) {
      containerRef.current.style.backgroundColor = theme.background ?? ''
    }
  }, [effectiveTheme, variant, themePreference])

  // ── Output: buffer at rAF rate ────────────────────────────
  useEffect(() => {
    let buf = ''
    let raf = 0

    const cleanup = window.electronAPI.onProcessOutput(({ projectId: pid, data }) => {
      if (pid === projectId) {
        buf += data
        if (!raf) {
          raf = requestAnimationFrame(() => {
            xtermRef.current?.write(buf)
            buf = ''
            raf = 0
          })
        }
      }
    })
    return () => {
      cancelAnimationFrame(raf)
      cleanup()
    }
  }, [projectId])

  // ── Status messages ───────────────────────────────────────
  useEffect(() => {
    const cleanup = window.electronAPI.onProcessStatus(({ projectId: pid, status }) => {
      if (pid === projectId && xtermRef.current) {
        xtermRef.current.write(`\r\n\x1b[2m*** ${status} ***\x1b[0m\r\n`)
      }
    })
    return cleanup
  }, [projectId])

  const handleDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    if (!projectRootRef.current || !hasProjectPathDragPayload(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDropActive(true)
  }

  const handleDragLeave = (event: ReactDragEvent<HTMLDivElement>) => {
    const related = event.relatedTarget
    if (related instanceof Node && event.currentTarget.contains(related)) return
    setDropActive(false)
  }

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    const projectRootPath = projectRootRef.current
    if (!projectRootPath || !hasProjectPathDragPayload(event.dataTransfer)) return
    event.preventDefault()
    event.stopPropagation()
    setDropActive(false)
    const relativePaths = readProjectPathsFromDataTransfer(event.dataTransfer)
    const term = xtermRef.current
    if (relativePaths.length === 0 || !term) return
    term.paste(formatTerminalPathInput(projectRootPath, relativePaths))
    term.focus()
  }

  return (
    <div className="relative h-full w-full" onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
      <div ref={containerRef} className="h-full w-full xterm-container" onClick={() => xtermRef.current?.focus()} />
      {dropActive ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-[color:var(--color-primary)]/5 ring-2 ring-inset ring-[color:var(--color-primary)]/55">
          <span className="rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] px-3 py-1 text-[11px] font-medium text-[color:var(--color-foreground)] shadow-[var(--shadow-popover)]">{t('terminalCollection.dropPathHint')}</span>
        </div>
      ) : null}
    </div>
  )
})
