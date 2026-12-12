import { ArrowLeft, Camera, ExternalLink, FilePlus2, Maximize2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { LocalAgentRunDetail } from '../../../shared/localAgent/types'
import { FileIcon } from '../../components/FileIcon'
import { Tooltip } from '../../components/ui/tooltip'
import { useI18n } from '../../i18n'
import { joinProjectPath } from '../../lib/projectPaths'
import { useAppStore } from '../../stores/appStore'
import { endProjectPathDrag, writeProjectPathsToDataTransfer } from '../code/code.treeDrag'
import { RequirementFilePreview } from '../requirements/RequirementFilePreview'
import { ToolbarPopover } from '../sessions/ToolbarPopover'
import { AgentFileCard } from './AgentFileCard'
import { AgentImageLightbox } from './AgentImageLightbox'
import { AgentPreviewFontMenu } from './AgentPreviewFontMenu'
import { formatAgentMessageTime } from './agent.ui'
import { useAgentPreviewFont } from './agentPreviewFont'
import { type AggregatedSessionChange, aggregateSessionChanges } from './agentRail.changes'
import { type AgentImageOutput, collectSessionImageOutputs } from './agentRail.images'

type AgentOutputsListProps = {
  projectId: string
  /** 当前会话的全部轮次；无会话时传空数组。 */
  turns: LocalAgentRunDetail[]
  selectedThreadId: string | null
  onSelect: (change: AggregatedSessionChange) => void
  /** 截图产出排序：desc=最新在前（默认），asc=最早在前。 */
  imageOrder?: 'desc' | 'asc'
}

/**
 * 概览「产出」分区内容：本会话模型**新建**的文件（kind=create，撤销过的不算）。
 * 点开由容器切到整栏只读预览（文档/计划等产出物），与「审阅」的 diff 视图区分。
 */
/** 截图产出：点击在右侧弹出悬浮卡片看大图，不切换整栏预览。 */
function ImageOutputCard({ output }: { output: AgentImageOutput }) {
  const { t } = useI18n()
  const [src, setSrc] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.electronAPI
      .readLocalImageAsDataUrl(output.path)
      .then((dataUrl) => {
        if (!cancelled) setSrc(dataUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [output.path])

  const title = output.label || t('localAgent.rail.imageOutputSource')
  const dimensions = output.width && output.height ? `${output.width}×${output.height}` : ''
  const subtitle = [t('localAgent.rail.imageOutputSource'), dimensions].filter(Boolean).join(' · ')
  const capturedAt = formatAgentMessageTime(output.at)

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-expanded={open}
        aria-label={t('localAgent.viewImage')}
        title={title}
        onClick={() => setOpen((current) => !current)}
        className={`flex h-14 w-full min-w-0 items-center gap-2 rounded-[10px] border px-2.5 text-left transition-colors ${
          open ? 'border-[color:var(--color-success)]/45 bg-[color:var(--color-success)]/16' : 'border-[color:var(--color-success)]/22 bg-[color:var(--color-success)]/10 hover:border-[color:var(--color-success)]/38 hover:bg-[color:var(--color-success)]/14'
        }`}
      >
        <span className="flex h-9 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40">
          {src ? <img src={src} alt={title} className="h-full w-full object-cover" draggable={false} /> : <Camera className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} />}
        </span>
        <span className="block min-w-0 flex-1">
          <span className="block truncate text-[11.5px] leading-4 text-[color:var(--color-foreground)]">{title}</span>
          <span className="block truncate text-[10px] leading-4 text-[color:var(--color-muted-foreground)]">{subtitle}</span>
        </span>
        <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{capturedAt}</span>
      </button>

      <ToolbarPopover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} width={420} maxHeight={520} placement="left-top">
        <div className="flex min-h-0 flex-col">
          <div className="flex items-center gap-2 border-b border-[color:var(--color-border)] px-3 py-2.5">
            <Camera className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
            <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[color:var(--color-foreground)]">{title}</span>
            {dimensions ? <span className="shrink-0 text-[10px] tabular-nums text-[color:var(--color-muted-foreground)]">{dimensions}</span> : null}
            <Tooltip content={t('localAgent.rail.imageOutputOpen')} delayMs={80}>
              <button
                type="button"
                aria-label={t('localAgent.rail.imageOutputOpen')}
                disabled={!src}
                onClick={() => {
                  setOpen(false)
                  setLightboxOpen(true)
                }}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            </Tooltip>
          </div>
          <div className="min-h-0 overflow-auto p-2">
            {src ? (
              <img src={src} alt={title} className="mx-auto max-h-[420px] w-auto max-w-full rounded-[10px] border border-[color:var(--color-border)] object-contain" draggable={false} />
            ) : (
              <p className="px-3 py-6 text-center text-[11px] text-[color:var(--color-muted-foreground)]">{t('localAgent.rail.imageOutputLoading')}</p>
            )}
          </div>
        </div>
      </ToolbarPopover>
      <AgentImageLightbox preview={lightboxOpen && src ? { src, name: title } : null} onClose={() => setLightboxOpen(false)} />
    </>
  )
}

export function AgentOutputsList({ projectId, turns, selectedThreadId, onSelect, imageOrder = 'desc' }: AgentOutputsListProps) {
  const { t } = useI18n()
  const outputs = useMemo(() => aggregateSessionChanges(projectId, turns).filter((change) => change.kind === 'create' && !change.undone), [projectId, turns])
  const images = useMemo(() => {
    const collected = collectSessionImageOutputs(turns)
    return imageOrder === 'asc' ? [...collected].reverse() : collected
  }, [turns, imageOrder])

  return (
    <div className="space-y-1.5 px-2 pb-3 pt-1">
      {!selectedThreadId || (outputs.length === 0 && images.length === 0) ? (
        <div className="flex flex-col items-center gap-1 px-3 py-4 text-center">
          <FilePlus2 className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />
          <p className="text-[11px] text-[color:var(--color-foreground)]">{selectedThreadId ? t('localAgent.rail.outputsEmpty') : t('localAgent.rail.outputsNoThread')}</p>
          <p className="text-[10px] leading-relaxed text-[color:var(--color-muted-foreground)]">{selectedThreadId ? t('localAgent.rail.outputsEmptyHint') : t('localAgent.rail.outputsNoThreadHint')}</p>
        </div>
      ) : (
        <>
          {images.map((image) => (
            <ImageOutputCard key={`image:${image.path}`} output={image} />
          ))}
          {outputs.map((change) => (
            <AgentFileCard
              key={change.path}
              path={change.path}
              draggable={change.scope !== 'absolute'}
              tone="output"
              icon={<FileIcon path={change.path} className="h-[18px] w-[18px] shrink-0" />}
              onClick={() => onSelect(change)}
              trailing={<span className="text-[10px] tabular-nums text-[color:var(--color-success)]">+{change.added}</span>}
            />
          ))}
        </>
      )}
    </div>
  )
}

type AgentOutputDetailProps = {
  projectId: string
  projectPath: string
  selected: AggregatedSessionChange
  onBack: () => void
}

/** 产出详情（整栏钻取）：直接预览新建文件内容。 */
export function AgentOutputDetail({ projectId, projectPath, selected, onBack }: AgentOutputDetailProps) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const openFilePreview = useAppStore((state) => state.openFilePreview)
  const previewFontControls = useAgentPreviewFont()
  const canOpenOriginal = selected.path.trim().length > 0

  // 原文件预览页按扩展名分发查看器（Markdown 默认预览态），比右栏只读预览更完整。
  const handleOpenOriginal = () => {
    if (!canOpenOriginal) return
    const absolutePath = selected.scope === 'absolute' ? selected.path : joinProjectPath(projectPath, selected.path)
    navigate('/preview')
    void openFilePreview(absolutePath, { refreshHistory: true })
  }

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 px-2.5 pb-1.5 pt-3">
        <Tooltip content={t('localAgent.rail.back')} delayMs={80}>
          <button type="button" aria-label={t('localAgent.rail.back')} onClick={onBack} className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]">
            <ArrowLeft className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
        <span
          draggable={selected.scope !== 'absolute'}
          onDragStart={
            selected.scope !== 'absolute'
              ? (event) => {
                  if (writeProjectPathsToDataTransfer(event.dataTransfer, [selected.path]) === 0) event.preventDefault()
                }
              : undefined
          }
          onDragEnd={selected.scope !== 'absolute' ? endProjectPathDrag : undefined}
          className={`min-w-0 flex-1 truncate font-mono text-[11px] text-[color:var(--color-foreground)] ${selected.scope !== 'absolute' ? 'cursor-grab active:cursor-grabbing' : ''}`}
          title={selected.path}
        >
          {selected.path}
        </span>
        <Tooltip content={t('localAgent.rail.openOriginalFile')} delayMs={80}>
          <button
            type="button"
            aria-label={t('localAgent.rail.openOriginalFile')}
            disabled={!canOpenOriginal}
            onClick={handleOpenOriginal}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </button>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1 px-2 pb-2" onContextMenuCapture={previewFontControls.handleContextMenuCapture}>
        {selected.scope === 'absolute' ? (
          <p className="flex h-full items-center justify-center px-6 text-center text-[11px] leading-relaxed text-[color:var(--color-muted-foreground)]">{t('localAgent.rail.externalOutputHint')}</p>
        ) : (
          <RequirementFilePreview
            key={selected.path}
            projectId={projectId}
            projectPath={projectPath}
            relativePath={selected.path}
            previewFont={previewFontControls.previewFont}
            onRevealFolder={(relativePath) => {
              void window.electronAPI.revealProjectFileInFileManager(projectPath, relativePath)
            }}
            onOpenInCodePage={(relativePath) => {
              void window.electronAPI.openProjectFilePath(projectPath, relativePath)
            }}
            t={t}
          />
        )}
      </div>

      {previewFontControls.menu ? (
        <AgentPreviewFontMenu
          x={previewFontControls.menu.x}
          y={previewFontControls.menu.y}
          showMarkdown={previewFontControls.menu.showMarkdown}
          scrollRoot={previewFontControls.menu.scrollRoot}
          markdownSize={previewFontControls.steps.markdownSize}
          sourceSize={previewFontControls.steps.sourceSize}
          onMarkdownStep={previewFontControls.steps.onMarkdownStep}
          onSourceStep={previewFontControls.steps.onSourceStep}
          onClose={previewFontControls.closeMenu}
        />
      ) : null}
    </section>
  )
}
