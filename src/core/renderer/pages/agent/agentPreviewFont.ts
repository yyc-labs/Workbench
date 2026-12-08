import { type MouseEvent as ReactMouseEvent, useCallback, useMemo, useState } from 'react'
import { readMonacoEditorFontSizePreference } from '../../lib/monacoFontPreference'

/**
 * Agent 右栏预览字号：页面级偏好，只写 localStorage，不影响需求页预览和全局编辑器字号。
 * Markdown 渲染正文与源码/普通文本（Monaco）分开存，右键预览区弹卡片调节。
 */
const MARKDOWN_FONT_STORAGE_KEY = 'workbench.agentPreviewMarkdownFontSize'
const SOURCE_FONT_STORAGE_KEY = 'workbench.agentPreviewSourceFontSize'

export const AGENT_PREVIEW_FONT_MIN = 10
export const AGENT_PREVIEW_FONT_MAX = 24
export const AGENT_MARKDOWN_PREVIEW_FONT_DEFAULT = 13.5
const MARKDOWN_FONT_STEP = 0.5
const SOURCE_FONT_STEP = 1

/** 右键卡片状态：作用域由内容区标记决定，markdown 文件同时给出预览与源码两行。 */
export type AgentPreviewFontMenuState = {
  x: number
  y: number
  showMarkdown: boolean
  /** 触发右键的预览容器：只跟随它内部的滚动关闭，流式对话自动滚动不能把卡片顶掉。 */
  scrollRoot: Element | null
}

export type AgentPreviewFontSteps = {
  markdownSize: number
  sourceSize: number
  onMarkdownStep: (direction: -1 | 1) => void
  onSourceStep: (direction: -1 | 1) => void
}

function clampMarkdownFontSize(value: number): number {
  if (!Number.isFinite(value)) return AGENT_MARKDOWN_PREVIEW_FONT_DEFAULT
  return Math.min(Math.max(Math.round(value * 2) / 2, AGENT_PREVIEW_FONT_MIN), AGENT_PREVIEW_FONT_MAX)
}

function clampSourceFontSize(value: number): number {
  return Math.min(Math.max(Math.round(value), AGENT_PREVIEW_FONT_MIN), AGENT_PREVIEW_FONT_MAX)
}

function readStoredFontSize(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key)
    const parsed = raw == null ? Number.NaN : Number.parseFloat(raw)
    return Number.isFinite(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeStoredFontSize(key: string, size: number): void {
  try {
    window.localStorage.setItem(key, String(size))
  } catch {
    // localStorage 不可写时仅本次会话生效。
  }
}

export function readAgentMarkdownPreviewFontSize(): number {
  const stored = readStoredFontSize(MARKDOWN_FONT_STORAGE_KEY)
  return stored == null ? AGENT_MARKDOWN_PREVIEW_FONT_DEFAULT : clampMarkdownFontSize(stored)
}

export function writeAgentMarkdownPreviewFontSize(size: number): void {
  writeStoredFontSize(MARKDOWN_FONT_STORAGE_KEY, clampMarkdownFontSize(size))
}

/** 未单独设置时跟随全局编辑器字号，首次调节后才落成页面级偏好。 */
export function readAgentSourceFontSize(): number {
  const stored = readStoredFontSize(SOURCE_FONT_STORAGE_KEY)
  return clampSourceFontSize(stored ?? readMonacoEditorFontSizePreference())
}

export function writeAgentSourceFontSize(size: number): void {
  writeStoredFontSize(SOURCE_FONT_STORAGE_KEY, clampSourceFontSize(size))
}

export function stepAgentMarkdownPreviewFontSize(current: number, direction: -1 | 1): number {
  return clampMarkdownFontSize(current + direction * MARKDOWN_FONT_STEP)
}

export function stepAgentSourceFontSize(current: number, direction: -1 | 1): number {
  return clampSourceFontSize(current + direction * SOURCE_FONT_STEP)
}

export function formatAgentPreviewFontSize(size: number): string {
  return Number.isInteger(size) ? String(size) : size.toFixed(1)
}

/**
 * 右栏预览字号控制器：字号状态 + 右键作用域判定 + 卡片开合。
 * 内容区由 RequirementFilePreview 打上 `data-preview-font-scope`（markdown/source）标记，
 * 右键命中标记才拦下原生菜单（含 Monaco 自带菜单）并弹出字号卡片。
 */
export function useAgentPreviewFont() {
  const [markdownSize, setMarkdownSize] = useState(readAgentMarkdownPreviewFontSize)
  const [sourceSize, setSourceSize] = useState(readAgentSourceFontSize)
  const [menu, setMenu] = useState<AgentPreviewFontMenuState | null>(null)

  const handleContextMenuCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const scope = target.closest('[data-preview-font-scope]')
    if (!scope) return
    event.preventDefault()
    event.stopPropagation()
    setMenu({
      x: event.clientX,
      y: event.clientY,
      showMarkdown: scope.getAttribute('data-preview-font-scope') === 'markdown',
      scrollRoot: event.currentTarget,
    })
  }, [])

  const handleMarkdownStep = useCallback(
    (direction: -1 | 1) => {
      const next = stepAgentMarkdownPreviewFontSize(markdownSize, direction)
      setMarkdownSize(next)
      writeAgentMarkdownPreviewFontSize(next)
    },
    [markdownSize],
  )

  const handleSourceStep = useCallback(
    (direction: -1 | 1) => {
      const next = stepAgentSourceFontSize(sourceSize, direction)
      setSourceSize(next)
      writeAgentSourceFontSize(next)
    },
    [sourceSize],
  )

  const closeMenu = useCallback(() => setMenu(null), [])

  const previewFont = useMemo(() => ({ markdownSize, sourceSize }), [markdownSize, sourceSize])
  const steps = useMemo<AgentPreviewFontSteps>(() => ({ markdownSize, sourceSize, onMarkdownStep: handleMarkdownStep, onSourceStep: handleSourceStep }), [markdownSize, sourceSize, handleMarkdownStep, handleSourceStep])

  return { previewFont, steps, menu, closeMenu, handleContextMenuCapture }
}
