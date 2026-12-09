import { useState } from 'react'
import { truncate } from '../lib/format'
import { ChevronRightIcon } from './icons'

const PREVIEW_CHARS = 26

/** 折叠态只留一行摘要：结束后取首行，流式时取最新一行的尾部，让人看得出还在产出。 */
function previewOf(text: string, live: boolean): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const last = lines.length - 1
  if (live) {
    const tail = lines[last] ?? ''
    return tail.length > PREVIEW_CHARS ? `…${tail.slice(-PREVIEW_CHARS)}` : tail
  }
  return truncate(lines[0] ?? '', PREVIEW_CHARS)
}

type ThinkingRowProps = { text: string; live?: boolean }

/**
 * 降级对话里的思考摘要行：默认只占一行，点开才展开原文并限高滚动。
 * 老 WebView 分支没有共享折叠组件，这里用最朴素的 button + 本地 state 实现同样的信息密度。
 */
export function ThinkingRow({ text, live = false }: ThinkingRowProps) {
  const [open, setOpen] = useState(false)
  const body = text.trim()
  if (!body) return null
  return (
    <div className={open ? 'think open' : 'think'}>
      <button type="button" className="think-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="think-chev">
          <ChevronRightIcon size={11} />
        </span>
        <span className="think-label">{live ? '思考中' : '思考'}</span>
        <span className="think-preview">{previewOf(body, live)}</span>
      </button>
      {open ? <div className="think-body">{body}</div> : null}
    </div>
  )
}
