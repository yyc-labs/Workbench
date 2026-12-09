import { useMemo, useState } from 'react'
import { highlightCode } from '../lib/highlight'

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // 部分 WebView 的 Clipboard API 需要更严格的用户手势/权限，退回 selection 方案。
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.readOnly = true
      area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0'
      document.body.append(area)
      area.select()
      const copied = document.execCommand('copy')
      area.remove()
      return copied
    } catch {
      return false
    }
  }
}

/** 围栏代码块：语言标签 + 一键复制 + 语法高亮，代码本身横向滚动。 */
export function CodeBlock({ language, code }: { language?: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const highlighted = useMemo(() => highlightCode(code, language), [code, language])

  const copy = async () => {
    if (await writeClipboard(code)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }
  }

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang">{language || 'text'}</span>
        <button type="button" className="md-code-copy" onClick={() => void copy()}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre>{highlighted ? <code className="md-code-hl" dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code>{code}</code>}</pre>
    </div>
  )
}
