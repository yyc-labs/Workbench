import { useEffect, useState } from 'react'
import { Sheet } from './Sheet'

/**
 * 重命名会话：只改标题（电脑端会顺带上锁，自动标题不再覆盖），不动任何消息。
 * 手机上确认成本高，所以给空标题直接禁用提交，并把长度限制在协议允许的 120 字内。
 */
export function RenameThreadSheet({ open, initial, onClose, onSubmit }: { open: boolean; initial: string; onClose: () => void; onSubmit: (title: string) => Promise<boolean> }) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) setValue(initial)
  }, [initial, open])

  const trimmed = value.trim()

  const submit = async () => {
    if (!trimmed || busy) return
    setBusy(true)
    try {
      const ok = await onSubmit(trimmed)
      if (ok) onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet open={open} title="重命名会话" onClose={onClose}>
      <div className="stack">
        <input
          className="field-input"
          value={value}
          maxLength={120}
          placeholder="给这次会话起个能认出来的名字"
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void submit()
            }
          }}
        />
        <button type="button" className="btn btn-primary btn-block" disabled={!trimmed || busy || trimmed === initial.trim()} onClick={() => void submit()}>
          {busy ? (
            <>
              <span className="spin spin-light" />
              正在保存
            </>
          ) : (
            '保存标题'
          )}
        </button>
        <p className="tiny-note">只改标题，消息与运行记录都不变；电脑端会话列表会同步更新。</p>
      </div>
    </Sheet>
  )
}
