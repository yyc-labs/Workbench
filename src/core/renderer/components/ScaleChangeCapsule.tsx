import { Type, ZoomIn } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useI18n } from '../i18n'

/** 统一的字号 / 页面缩放变化反馈：缩放百分比或当前字号。 */
export type ScaleChangePayload = { kind: 'zoom'; factor: number } | { kind: 'font'; editor?: number; preview?: number }

export type ScaleChangeNotice = { id: number; payload: ScaleChangePayload }

const VISIBLE_DURATION_MS = 1400

let currentNotice: ScaleChangeNotice | null = null
let noticeSeq = 0
let hideTimer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** 在窗口上方显示统一的大胶囊；连续变化会刷新内容并重新计时。 */
export function showScaleChange(payload: ScaleChangePayload): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  noticeSeq += 1
  currentNotice = { id: noticeSeq, payload }
  emit()
  hideTimer = setTimeout(() => {
    hideTimer = null
    currentNotice = null
    emit()
  }, VISIBLE_DURATION_MS)
}

export function hideScaleChange(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  currentNotice = null
  emit()
}

export function useScaleChangeNotice(): ScaleChangeNotice | null {
  const [notice, setNotice] = useState<ScaleChangeNotice | null>(currentNotice)
  useEffect(() => {
    const sync = () => setNotice(currentNotice)
    listeners.add(sync)
    sync()
    return () => {
      listeners.delete(sync)
    }
  }, [])
  return notice
}

/** 全局挂载一次：所有缩放 / 字号变化统一在此显示，替代各处的小角标。 */
export function ScaleChangeCapsule() {
  const notice = useScaleChangeNotice()
  const { t } = useI18n()
  if (!notice) return null

  const { payload } = notice
  const isZoom = payload.kind === 'zoom'
  const label = payload.kind === 'zoom' ? `${t('common.scaleZoom')} ${Math.round(payload.factor * 100)}%` : [payload.editor != null ? `${t('common.scaleEditorFont')} ${payload.editor}px` : '', payload.preview != null ? `${t('common.scalePreviewFont')} ${payload.preview}px` : ''].filter(Boolean).join(' · ')

  // 不挂 key：连续滚轮只更新胶囊里的文字，不重建节点、不重播入场动画。
  return createPortal(
    <div className="scale-change-capsule" role="status" aria-live="polite">
      {isZoom ? <ZoomIn className="scale-change-capsule-icon" aria-hidden="true" /> : <Type className="scale-change-capsule-icon" aria-hidden="true" />}
      <span>{label}</span>
    </div>,
    document.body,
  )
}
