import { Check, ChevronDown, Copy, Folder, Pencil } from 'lucide-react'
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FileIcon } from './FileIcon'
import { formatAgentMessageTime } from './helpers'
import { useAgentUi } from './services'
import type { AgentUiFileAttachment, AgentUiImageAttachment, AgentUiMessage } from './types'
import { Tooltip } from './ui/Tooltip'

const USER_BUBBLE_COLLAPSED_HEIGHT = 120

function AttachmentThumb({ attachment }: { attachment: AgentUiImageAttachment }) {
  const { loadImageDataUrl, openImagePreview } = useAgentUi()
  const [src, setSrc] = useState<string | null>(attachment.dataUrl ?? null)
  useEffect(() => {
    if (attachment.dataUrl || !attachment.path || !loadImageDataUrl) return
    let cancelled = false
    void loadImageDataUrl(attachment.path)
      .then((data) => {
        if (!cancelled) setSrc(data)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [attachment.path, attachment.dataUrl, loadImageDataUrl])
  return (
    <button
      type="button"
      disabled={!src}
      className="h-24 w-24 cursor-zoom-in overflow-hidden rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/40 disabled:cursor-default"
      title={attachment.name}
      aria-label={attachment.name}
      onClick={() => src && openImagePreview?.({ src, name: attachment.name })}
    >
      {src ? <img src={src} alt={attachment.name} className="h-full w-full object-cover" draggable={false} /> : null}
    </button>
  )
}

function FileMessageChip({ file, onOpen }: { file: AgentUiFileAttachment; onOpen?: (file: AgentUiFileAttachment) => void }) {
  const { t } = useAgentUi()
  const isDirectory = file.kind === 'directory'
  const canOpen = Boolean(onOpen && file.relativePath)
  const chipClassName = `inline-flex h-8 max-w-[280px] items-center gap-1.5 rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-accent)]/55 px-2.5 text-left text-[11px] text-[color:var(--color-foreground)] ${canOpen ? 'cursor-pointer transition-colors hover:border-[color:var(--color-primary)]/45 hover:bg-[color:var(--color-accent)]' : ''}`
  const chipContent = (
    <>
      {isDirectory ? <Folder className="h-4 w-4 shrink-0 text-[color:var(--color-muted-foreground)]" strokeWidth={1.7} /> : <FileIcon path={file.relativePath ?? file.name} className="h-4 w-4 shrink-0" />}
      <span className="truncate">
        {file.name}
        {isDirectory ? '/' : ''}
      </span>
      {file.relativePath ? null : <span className="shrink-0 text-[10px] text-[color:var(--color-warning)]">{t('localAgent.fileOutsideProject')}</span>}
    </>
  )
  return (
    <Tooltip content={<span className="block break-all font-mono">{file.path}</span>} className="min-w-0">
      {canOpen ? (
        <button type="button" className={chipClassName} aria-label={file.name} onClick={() => onOpen?.(file)}>
          {chipContent}
        </button>
      ) : (
        <span className={chipClassName}>{chipContent}</span>
      )}
    </Tooltip>
  )
}

export type AgentUserMessageProps = {
  message: AgentUiMessage
  pending?: boolean
  onEdit?: (content: string) => void
  onOpenAttachmentFile?: (file: AgentUiFileAttachment) => void
  /** 浏览器标签/网页标注等宿主专属 chip；不提供时只展示图片与文件附件。 */
  renderContextNotes?: (message: AgentUiMessage) => ReactNode
  forceMeta?: boolean
}

export function AgentUserMessage({ message, pending = false, onEdit, onOpenAttachmentFile, renderContextNotes, forceMeta = false }: AgentUserMessageProps) {
  const { t } = useAgentUi()
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const [contentHeight, setContentHeight] = useState(0)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const content = message.content.trim()

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  useLayoutEffect(() => {
    const element = bubbleRef.current
    if (!element) return
    const measure = () => {
      setOverflowing(element.scrollHeight > USER_BUBBLE_COLLAPSED_HEIGHT + 1)
      setContentHeight(element.scrollHeight)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const copyMessage = () => {
    void navigator.clipboard
      .writeText(message.content)
      .then(() => setCopied(true))
      .catch(() => undefined)
  }

  const toggleExpanded = () => {
    const selection = window.getSelection()
    const anchor = selection?.anchorNode
    if (selection && !selection.isCollapsed && anchor && bubbleRef.current?.contains(anchor)) return
    setExpanded((value) => !value)
  }

  const bubbleInteractionProps = overflowing
    ? {
        role: 'button' as const,
        tabIndex: 0,
        'aria-expanded': expanded,
        onClick: toggleExpanded,
        onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          toggleExpanded()
        },
      }
    : {}

  const contextNotes = renderContextNotes ? renderContextNotes(message) : null
  return (
    <div data-agent-message-id={message.id} className={`group flex scroll-mt-6 flex-col items-end gap-1 ${pending ? 'agent-echo-enter' : ''}`}>
      {message.attachments?.length ? (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-2">
          {message.attachments.map((attachment) => (
            <AttachmentThumb key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {message.files?.length ? (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">
          {message.files.map((file) => (
            <FileMessageChip key={file.id} file={file} onOpen={onOpenAttachmentFile} />
          ))}
        </div>
      ) : null}
      {contextNotes ? <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">{contextNotes}</div> : null}
      {content ? (
        <Tooltip content={t(expanded ? 'localAgent.messageActions.collapse' : 'localAgent.messageActions.expand')} disabled={!overflowing} delayMs={120} interactive={false} className="flex max-w-[78%]">
          <div
            ref={bubbleRef}
            {...bubbleInteractionProps}
            className={`relative min-w-0 rounded-[20px] bg-[color:var(--color-accent)]/55 px-4 py-3 text-sm leading-6 text-[color:var(--color-foreground)] whitespace-pre-wrap break-words ${overflowing ? 'cursor-pointer overflow-hidden outline-none transition-[max-height] duration-300 ease-out focus-visible:ring-2 focus-visible:ring-[color:var(--color-primary)]/35' : ''}`}
            style={overflowing ? { maxHeight: expanded ? contentHeight + 2 : USER_BUBBLE_COLLAPSED_HEIGHT } : undefined}
          >
            {message.content}
            {overflowing && !expanded ? (
              <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 flex h-10 items-end justify-center pb-1" style={{ background: 'linear-gradient(to top, color-mix(in srgb, var(--color-accent) 55%, var(--color-background)), transparent)' }}>
                <ChevronDown className="h-3.5 w-3.5 text-[color:var(--color-muted-foreground)]" strokeWidth={1.8} />
              </span>
            ) : null}
          </div>
        </Tooltip>
      ) : null}
      {!pending ? (
        <div className={`flex items-center gap-1.5 pr-1 text-[11px] text-[color:var(--color-muted-foreground)] ${forceMeta ? 'opacity-100' : 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'}`}>
          {content && onEdit ? (
            <button
              type="button"
              onClick={() => onEdit(message.content)}
              title={t('localAgent.messageActions.edit')}
              aria-label={t('localAgent.messageActions.edit')}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              <Pencil className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          ) : null}
          {content ? (
            <button
              type="button"
              onClick={copyMessage}
              title={copied ? t('common.copied') : t('localAgent.messageActions.copy')}
              aria-label={t('localAgent.messageActions.copy')}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[color:var(--color-success)]" strokeWidth={2} /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />}
            </button>
          ) : null}
          <span className="ml-0.5 text-[12px] tabular-nums">{formatAgentMessageTime(message.at)}</span>
        </div>
      ) : null}
    </div>
  )
}
