import type { RuntimeChoiceOption } from '../lib/runtimeOptions'
import { CheckIcon } from './icons'
import { Sheet } from './Sheet'

/** 模式 / 模型 / 配置项的通用单选弹层：沿用模型弹层的行式列表。 */
export function RuntimeOptionSheet({ open, title, note, options, value, onClose, onSelect }: { open: boolean; title: string; note?: string; options: RuntimeChoiceOption[]; value: string; onClose: () => void; onSelect: (value: string) => void }) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      <div className="stack">
        {options.map((option) => {
          const selected = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              className={`model-row${selected ? ' sel' : ''}`}
              onClick={() => {
                onSelect(option.value)
                onClose()
              }}
            >
              <span className="model-glyph" aria-hidden="true">
                {(option.name.trim()[0] ?? '?').toUpperCase()}
              </span>
              <div className="model-main">
                <b>{option.name}</b>
                <span>{option.description ?? option.value}</span>
              </div>
              {selected ? (
                <span className="model-check">
                  <CheckIcon size={12} />
                </span>
              ) : null}
            </button>
          )
        })}
        {options.length === 0 ? (
          <div className="empty" style={{ padding: '12px 4px' }}>
            Agent 没有声明可选项。
          </div>
        ) : null}
        {note ? <p className="tiny-note">{note}</p> : null}
      </div>
    </Sheet>
  )
}
