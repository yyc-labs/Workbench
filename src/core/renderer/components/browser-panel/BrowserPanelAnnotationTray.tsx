import { Crosshair, Highlighter, Send, Trash2, X } from 'lucide-react'
import { type CSSProperties, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserPanelAnnotation } from '../../../shared/browserPanel/annotation'
import { browserAnnotationLabel } from '../../../shared/browserPanel/annotation'
import { useI18n } from '../../i18n'

const TRAY_WIDTH = 320
const TRAY_MAX_HEIGHT = 360

interface AnchorRect {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * 网页标注列表卡片。
 *
 * 挂在浏览器头部按钮下方：一条标注 = 一条「发给 Agent」的上下文，
 * 支持单条/全部发送、页面内定位、删除。定位靠按钮锚点算位置，不抢文档流。
 */
export function BrowserPanelAnnotationTray({
  annotations,
  anchor,
  onClose,
  onSend,
  onRemove,
  onFocus,
}: {
  annotations: BrowserPanelAnnotation[]
  anchor: AnchorRect
  onClose: () => void
  onSend: (annotations: BrowserPanelAnnotation[]) => void
  onRemove: (annotation: BrowserPanelAnnotation) => void
  onFocus: (annotation: BrowserPanelAnnotation) => void
}) {
  const { t } = useI18n()
  const cardRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const card = cardRef.current
      if (!card) return
      if (card.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    // 捕获阶段关闭：与页面内其他浮层（右键卡、菜单）同一套「点外面即收起」的手感。
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  const style = useMemo<CSSProperties>(() => {
    const viewportWidth = window.innerWidth
    const left = Math.min(Math.max(8, anchor.right - TRAY_WIDTH), Math.max(8, viewportWidth - TRAY_WIDTH - 8))
    const top = Math.min(anchor.bottom + 6, Math.max(8, window.innerHeight - TRAY_MAX_HEIGHT - 8))
    return { left, top, width: TRAY_WIDTH, maxHeight: TRAY_MAX_HEIGHT }
  }, [anchor.bottom, anchor.right])

  return createPortal(
    <div ref={cardRef} className="browser-annotation-tray" style={style} role="dialog" aria-label={t('codeWorkspace.browserAnnotationTrayTitle')}>
      <div className="browser-annotation-tray-head">
        <span className="browser-annotation-tray-title">
          <Highlighter className="h-3.5 w-3.5" strokeWidth={1.9} />
          {t('codeWorkspace.browserAnnotationTrayTitle')}
          <span className="browser-annotation-tray-count">{annotations.length}</span>
        </span>
        <div className="browser-annotation-tray-head-actions">
          <button type="button" className="browser-annotation-send-all" onClick={() => onSend(annotations)} disabled={annotations.length === 0}>
            <Send className="h-3 w-3" strokeWidth={2} />
            {t('codeWorkspace.browserAnnotationSendAll')}
          </button>
          <button type="button" className="browser-panel-icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>
      <div className="browser-annotation-tray-list">
        {annotations.map((annotation, index) => (
          <div key={annotation.id} className="browser-annotation-item" style={{ '--annotation-index': index } as CSSProperties}>
            <span className="browser-annotation-item-index">{index + 1}</span>
            <div className="browser-annotation-item-body">
              <p className="browser-annotation-item-note">{browserAnnotationLabel(annotation)}</p>
              {annotation.selector ? <code className="browser-annotation-item-selector">{annotation.selector}</code> : null}
              <div className="browser-annotation-item-actions">
                <button type="button" onClick={() => onSend([annotation])} title={t('codeWorkspace.browserAnnotationSendOne')}>
                  <Send className="h-3 w-3" strokeWidth={2} />
                  {t('codeWorkspace.browserAnnotationSend')}
                </button>
                <button type="button" onClick={() => onFocus(annotation)} title={t('codeWorkspace.browserAnnotationLocate')}>
                  <Crosshair className="h-3 w-3" strokeWidth={2} />
                  {t('codeWorkspace.browserAnnotationLocate')}
                </button>
                <button type="button" className="is-danger" onClick={() => onRemove(annotation)} title={t('codeWorkspace.browserAnnotationRemove')} aria-label={t('codeWorkspace.browserAnnotationRemove')}>
                  <Trash2 className="h-3 w-3" strokeWidth={2} />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <p className="browser-annotation-tray-hint">{t('codeWorkspace.browserAnnotationTrayHint')}</p>
    </div>,
    document.body,
  )
}
