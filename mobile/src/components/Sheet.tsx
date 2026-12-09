import { type ReactNode, useEffect, useRef } from 'react'
import { pushBackOverlay } from '../lib/backOverlays'

export function Sheet({
  open,
  title,
  header,
  onClose,
  children,
}: {
  open: boolean
  title?: string
  /** 标题行下方常驻区：不随内容滚动。 */
  header?: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return
    return pushBackOverlay(() => onCloseRef.current())
  }, [open])

  if (!open) return null
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(event) => event.stopPropagation()}>
        <div className="sheet-head">
          <span className="sheet-grabber" aria-hidden="true" />
          <div className="row between" style={{ marginBottom: 12 }}>
            {title ? <h3>{title}</h3> : <span />}
            <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
              取消
            </button>
          </div>
          {header}
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  )
}
