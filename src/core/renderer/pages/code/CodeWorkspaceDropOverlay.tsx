import { Layers } from 'lucide-react'
import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../../i18n'
import type { WorkspaceDropOverlayState } from './code.workspaceRailDrag'
import type { DropRectLike, WorkspaceDropZone } from './code.workspaceRailModel'

const ZONE_ORDER: readonly WorkspaceDropZone[] = ['left', 'right', 'top', 'bottom']

function rectStyle(rect: DropRectLike): CSSProperties {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
}

function edgeStyle(rect: DropRectLike, zone: WorkspaceDropZone): CSSProperties {
  if (zone === 'left') return { left: rect.left, top: rect.top, width: rect.width * 0.22, height: rect.height }
  if (zone === 'right') return { left: rect.left + rect.width * 0.78, top: rect.top, width: rect.width * 0.22, height: rect.height }
  if (zone === 'top') return { left: rect.left, top: rect.top, width: rect.width, height: rect.height * 0.22 }
  return { left: rect.left, top: rect.top + rect.height * 0.78, width: rect.width, height: rect.height * 0.22 }
}

function ghostStyle(rect: DropRectLike, zone: WorkspaceDropZone): CSSProperties {
  const halfWidth = Math.max(0, rect.width / 2 - 2)
  const halfHeight = Math.max(0, rect.height / 2 - 2)
  if (zone === 'left') return { left: rect.left, top: rect.top, width: halfWidth, height: rect.height }
  if (zone === 'right') return { left: rect.left + rect.width / 2 + 2, top: rect.top, width: halfWidth, height: rect.height }
  if (zone === 'top') return { left: rect.left, top: rect.top, width: rect.width, height: halfHeight }
  return { left: rect.left, top: rect.top + rect.height / 2 + 2, width: rect.width, height: halfHeight }
}

const SIDE_KEY: Record<WorkspaceDropZone, string> = {
  left: 'codeWorkspace.workspaceDropSideLeft',
  right: 'codeWorkspace.workspaceDropSideRight',
  top: 'codeWorkspace.workspaceDropSideTop',
  bottom: 'codeWorkspace.workspaceDropSideBottom',
}

export function CodeWorkspaceDropOverlay({ state }: { state: WorkspaceDropOverlayState | null }) {
  const { t } = useI18n()
  if (!state) return null
  const { rect, zone, allowed, active, mode, subZone, appendRect, appendAllowed } = state

  const hintText = (() => {
    if (mode === 'workingSet') {
      if (subZone === 'append') return t(appendAllowed === false ? 'codeWorkspace.workingSetAppendNoActive' : 'codeWorkspace.workingSetAppendReleaseHint')
      return t('codeWorkspace.workingSetDropReleaseHint')
    }
    if (mode === 'panelMerge') return t('codeWorkspace.workspaceDropMergeHint')
    if (mode === 'panel') {
      if (!zone) return t('codeWorkspace.workspaceDropEdgeHint')
      if (!allowed) return t('codeWorkspace.workspaceDropBlocked')
      return t('codeWorkspace.workspaceDropReleaseHint', { side: t(SIDE_KEY[zone]) })
    }
    if (!allowed) return t('codeWorkspace.workspaceDropBlocked')
    return active ? t('codeWorkspace.workspaceDropRootReleaseHint') : t('codeWorkspace.workspaceEmptyDropHint')
  })()

  const renderWorkingSetCard = (cardRect: DropRectLike, highlighted: boolean, label: string, disabled: boolean) => (
    <div
      className={`absolute items-center justify-center rounded-[14px] border-[1.5px] border-dashed text-center backdrop-blur-[6px] transition-colors ${cardRect.height < 60 ? 'flex flex-row gap-1.5' : 'flex flex-col gap-1.5'} ${cardRect.width < 120 ? 'px-1' : 'px-3'} ${
        disabled
          ? 'border-[color:var(--color-warning)]/60 bg-[color:var(--color-warning-background)]/45 text-[color:var(--color-warning)]'
          : highlighted
            ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/[0.14] text-[color:var(--color-primary)]'
            : 'border-[color:var(--color-primary)]/45 bg-[color:var(--color-card)]/72 text-[color:var(--color-muted-foreground)]'
      }`}
      style={rectStyle(cardRect)}
    >
      <Layers className="h-5 w-5 shrink-0" />
      {cardRect.width >= 120 ? <span className="max-w-[240px] text-[11px] leading-relaxed">{label}</span> : null}
    </div>
  )

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[9500]" aria-hidden="true">
      {mode === 'panelMerge' ? (
        <div className="absolute flex flex-col items-center justify-center gap-1 rounded-[14px] border-[1.5px] border-dashed border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/[0.12] text-[color:var(--color-primary)] backdrop-blur-[4px]" style={rectStyle(rect)}>
          <Layers className="h-5 w-5 shrink-0" />
          <span className="max-w-[240px] px-3 text-center text-[11px] leading-relaxed">{t('codeWorkspace.workspaceDropMergeHint')}</span>
        </div>
      ) : mode === 'panel' ? (
        <>
          <div className="absolute rounded-[10px] border border-dashed border-[color:var(--color-primary)]/45 bg-[color:var(--color-primary)]/[0.03]" style={rectStyle(rect)} />
          {ZONE_ORDER.map((item) => {
            const isTarget = zone === item && active
            const className = isTarget ? (allowed ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/[0.12]' : 'border-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]/60') : 'border-[color:var(--color-primary)]/25 bg-[color:var(--color-primary)]/[0.03]'
            return <div key={item} className={`absolute rounded-lg border-[1.5px] border-dashed transition-colors ${className}`} style={edgeStyle(rect, item)} />
          })}
          {zone && active ? (
            <div className={`absolute rounded-lg border-[1.5px] border-dashed transition-colors ${allowed ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/10' : 'border-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]/40'}`} style={ghostStyle(rect, zone)} />
          ) : null}
        </>
      ) : mode === 'workingSet' ? (
        appendRect && appendRect.top > rect.top ? (
          <>
            {renderWorkingSetCard({ ...rect, height: Math.max(0, appendRect.top - rect.top - 4) }, subZone === 'create', t('codeWorkspace.workingSetDropPlaceholder'), false)}
            {renderWorkingSetCard(appendRect, subZone === 'append', t(subZone === 'append' && appendAllowed === false ? 'codeWorkspace.workingSetAppendNoActive' : 'codeWorkspace.workingSetAppendDropHint'), appendAllowed === false)}
          </>
        ) : (
          renderWorkingSetCard(rect, active, t('codeWorkspace.workingSetDropPlaceholder'), false)
        )
      ) : (
        <div
          className={`absolute flex items-center justify-center rounded-[14px] border-[1.5px] border-dashed px-3 text-center text-[11px] leading-relaxed backdrop-blur-[6px] transition-colors ${
            !allowed
              ? 'border-[color:var(--color-warning)] bg-[color:var(--color-warning-background)]/55 text-[color:var(--color-warning)]'
              : active
                ? 'border-[color:var(--color-primary)] bg-[color:var(--color-primary)]/[0.14] text-[color:var(--color-primary)]'
                : 'border-[color:var(--color-primary)]/45 bg-[color:var(--color-card)]/72 text-[color:var(--color-muted-foreground)]'
          }`}
          style={rectStyle(rect)}
        >
          <span className="max-w-[240px]">{allowed ? t('codeWorkspace.workspaceDropPlaceholder') : t('codeWorkspace.workspaceNotEnoughSpace')}</span>
        </div>
      )}
      {state.hintVisible ? (
        <div className="absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-full bg-[color:var(--color-foreground)]/90 px-3 py-1.5 text-[11px] text-[color:var(--color-background)] shadow-[var(--shadow-popover)]">
          <span>{hintText}</span>
          {mode !== 'empty' ? <span className="rounded-[4px] border border-[color:var(--color-background)]/35 px-1 text-[9.5px] opacity-80">Esc</span> : null}
        </div>
      ) : null}
    </div>,
    document.body,
  )
}
