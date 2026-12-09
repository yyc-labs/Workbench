import { Sheet } from './Sheet'

/**
 * 停止正在运行的一轮是破坏性动作：手机上手势误差大，统一先过这个确认面板，
 * 避免通知浮层、滑动、误触把长任务中断掉。默认动作是「继续运行」。
 */
export function StopRunSheet({
  open,
  hint,
  onClose,
  onConfirm,
}: {
  open: boolean
  /** 说明这一轮会丢什么，默认给出通用文案。 */
  hint?: string
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <Sheet open={open} title="停止这次运行？" onClose={onClose}>
      <p className="sheet-hint">{hint ?? '停止会立刻中断这一轮，已完成的工具调用和产出会保留。'}</p>
      <div className="sheet-actions">
        <button
          type="button"
          className="btn btn-block btn-quiet btn-danger-text"
          onClick={() => {
            onConfirm()
            onClose()
          }}
        >
          停止运行
        </button>
        <button type="button" className="btn btn-block btn-primary" onClick={onClose}>
          继续运行
        </button>
      </div>
    </Sheet>
  )
}
