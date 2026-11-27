import { ImageOff, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ModalShell } from '../../components/ModalShell'
import { Tooltip } from '../../components/ui/tooltip'
import { ZoomPanViewport } from '../../components/ZoomPanViewport'
import { joinProjectPath } from '../../lib/projectPaths'
import { isDirectImageSrc, joinPosixPaths, toProjectWorkbenchImageUrl } from '../code/code.markdown'
import { toFileUrlFromAbsolutePath } from '../code/code.markdownUrls'
import type { RequirementImageAttachment, RequirementPathReference } from './requirement.imagePaste'
import { REQUIREMENT_BODY_DIRECTORY } from './requirement.imagePaste'
import type { InlineRefColorKey, InlineRefToken } from './requirement.inlineRef'
import { inlineRefChip, inlineRefFullPath, inlineRefIconKey } from './requirement.inlineRef'
import { REF_ICONS } from './requirement.refIcons'

/** 输入框里的图片引用一律走项目内绝对路径：先试 yyc-workbench 流式，再回落 dataURL。 */
function useAttachmentImageSrc(attachment: RequirementImageAttachment, projectPath: string): string {
  const [displaySrc, setDisplaySrc] = useState('')

  useEffect(() => {
    let cancelled = false
    const absolutePath = joinProjectPath(projectPath, attachment.relativePath)
    const candidate = toFileUrlFromAbsolutePath(absolutePath) || absolutePath
    if (isDirectImageSrc(candidate)) {
      setDisplaySrc(candidate)
      return () => {
        cancelled = true
      }
    }
    const workbenchSrc = toProjectWorkbenchImageUrl(candidate, projectPath)
    if (workbenchSrc) {
      setDisplaySrc(workbenchSrc)
      return () => {
        cancelled = true
      }
    }
    setDisplaySrc('')
    void window.electronAPI
      .readLocalImageAsDataUrl(candidate)
      .then((dataUrl) => {
        if (!cancelled) setDisplaySrc(dataUrl)
      })
      .catch(() => {
        if (!cancelled) setDisplaySrc('')
      })
    return () => {
      cancelled = true
    }
  }, [attachment.relativePath, projectPath])

  return displaySrc
}

function AttachmentThumb({ attachment, projectPath, onRemove }: { attachment: RequirementImageAttachment; projectPath: string; onRemove: () => void }) {
  const displaySrc = useAttachmentImageSrc(attachment, projectPath)
  const [isPreviewOpen, setIsPreviewOpen] = useState(false)

  return (
    <>
      <div className="group relative">
        <button
          type="button"
          onClick={() => displaySrc && setIsPreviewOpen(true)}
          title={attachment.name}
          aria-label={attachment.name}
          className="block h-14 w-14 overflow-hidden rounded-[12px] border border-[color:var(--color-border)] bg-[color:var(--color-background-sunken)] transition-colors hover:border-[color:var(--color-primary)]/50"
        >
          {displaySrc ? <img src={displaySrc} alt={attachment.name} className="h-full w-full object-cover" draggable={false} /> : <ImageOff className="h-4 w-4 text-[color:var(--color-muted-foreground)]" />}
        </button>
        <button
          type="button"
          onClick={onRemove}
          title={attachment.name}
          aria-label={attachment.name}
          className="absolute -right-1.5 -top-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full border border-[color:var(--color-border)] bg-[color:var(--color-popover)] text-[color:var(--color-muted-foreground)] opacity-0 transition-opacity hover:text-[color:var(--color-foreground)] group-hover:opacity-100"
        >
          <X className="h-2.5 w-2.5" />
        </button>
      </div>
      <ModalShell open={isPreviewOpen} onClose={() => setIsPreviewOpen(false)} widthClassName="max-w-[min(1440px,calc(100vw-32px))]" baseZIndex={1240} ariaLabel={attachment.name} overlayClassName="backdrop-blur-0 bg-black/35" panelClassName="code-markdown-image-preview-modal p-4 sm:p-5">
        <div className="flex h-full min-h-0 flex-col">
          <div className="mb-3 flex min-w-0 items-center justify-between gap-4">
            <p className="truncate text-sm font-semibold text-[color:var(--color-foreground)]">{attachment.name}</p>
            <button type="button" className="quiet-control flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 text-[color:var(--color-muted-foreground)]" onClick={() => setIsPreviewOpen(false)}>
              <X className="h-4 w-4" />
            </button>
          </div>
          <ZoomPanViewport resetKey={displaySrc}>
            <div className="code-markdown-image-preview-canvas">{displaySrc ? <img src={displaySrc} alt={attachment.name} draggable={false} /> : null}</div>
          </ZoomPanViewport>
        </div>
      </ModalShell>
    </>
  )
}

/** 路径引用图例：图标和正文里的标识胶囊同源，颜色按同一份色号对上；末段名做正文，完整相对路径交给悬浮 tip；点击 = 在文件树里定位。 */
function AttachmentPathChip({ activateLabel, colorKey, onActivate, onRemove, removeLabel, token }: { activateLabel: string; colorKey?: InlineRefColorKey; onActivate?: (reference: RequirementPathReference) => void; onRemove: () => void; removeLabel: string; token: InlineRefToken }) {
  const Icon = REF_ICONS[inlineRefIconKey(token)]
  const chip = inlineRefChip(token)
  const reference: RequirementPathReference = { kind: token.kind === 'directory' ? 'directory' : 'file', name: token.label, relativePath: token.relativePath }

  return (
    <span data-ref-color={colorKey ?? undefined} className="group/chip relative inline-flex h-7 max-w-[260px] items-center rounded-full border border-[color:var(--color-ref-border)] bg-[color:var(--color-ref-bg)] pl-1 pr-1 text-[11px] text-[color:var(--color-foreground)]">
      <Tooltip
        content={
          <span className="block">
            <span className="block break-all font-mono">{inlineRefFullPath(token)}</span>
            {onActivate ? <span className="mt-1 block text-[11px] opacity-70">{activateLabel}</span> : null}
          </span>
        }
        className="min-w-0"
      >
        <button type="button" onClick={() => onActivate?.(reference)} disabled={!onActivate} title={reference.name} aria-label={reference.name} className="flex min-w-0 items-center gap-1.5 rounded-full px-1.5 py-1 text-left transition-colors enabled:hover:bg-[color:var(--color-accent)] disabled:cursor-default">
          <Icon className="h-3.5 w-3.5 shrink-0 text-[color:var(--color-ref-tint)]" />
          <span className="block min-w-0 truncate leading-5">{chip.name}</span>
          {chip.suffix ? <span className="shrink-0 text-[color:var(--color-ref-tint)]">{chip.suffix}</span> : null}
        </button>
      </Tooltip>
      <button
        type="button"
        onClick={onRemove}
        title={removeLabel}
        aria-label={removeLabel}
        className="ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[color:var(--color-muted-foreground)] transition-colors hover:bg-[color:var(--color-accent)] hover:text-[color:var(--color-foreground)]"
      >
        <X className="h-2.5 w-2.5" />
      </button>
    </span>
  )
}

/**
 * 正文里引用标识的图例行：标识本体已经写在文字中间（带底色），这里只负责
 * 「有几枚、是哪枚、点一下定位、✕ 删掉这一段」，图片那几枚仍旧显示缩略图便于点开看大图。
 */
export function RequirementComposerAttachments({
  activateLabel,
  colorKeys,
  hint,
  onActivate,
  onRemove,
  projectPath,
  refs,
  removeLabel,
}: {
  activateLabel: string
  /** 与正文标识同一份色号（按 refs 下标对齐），图例和胶囊颜色一致。 */
  colorKeys?: readonly InlineRefColorKey[]
  hint?: string
  onActivate?: (reference: RequirementPathReference) => void
  onRemove: (token: InlineRefToken, index: number) => void
  projectPath: string
  refs: InlineRefToken[]
  removeLabel: string
}) {
  if (refs.length === 0 && !hint) return null
  const occurrences = new Map<string, number>()

  return (
    <div className="flex flex-wrap items-center gap-2">
      {refs.map((token, index) => {
        const order = occurrences.get(token.text) ?? 0
        occurrences.set(token.text, order + 1)
        const key = `${token.text}#${order}`
        if (token.kind === 'image') {
          // 图片标识的路径相对需求正文目录，缩略图要按项目根解析。
          const attachment: RequirementImageAttachment = { markdownRef: token.text, name: token.label, relativePath: joinPosixPaths(REQUIREMENT_BODY_DIRECTORY, token.relativePath) }
          return <AttachmentThumb key={key} attachment={attachment} projectPath={projectPath} onRemove={() => onRemove(token, index)} />
        }
        return <AttachmentPathChip key={key} token={token} colorKey={colorKeys?.[index]} activateLabel={activateLabel} removeLabel={removeLabel} onActivate={onActivate} onRemove={() => onRemove(token, index)} />
      })}
      {hint ? <p className="min-w-0 text-[11px] leading-5 text-[color:var(--color-muted-foreground)]">{hint}</p> : null}
    </div>
  )
}
