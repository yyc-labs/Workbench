import { useMemo } from 'react'
import { useFilePreview, useFilePreviewT } from '../host'

/**
 * 只读代码视图：行号 + 宿主语法高亮 + 横向滚动。
 *
 * 为什么不直接搬 Monaco：手机 WebView 跑不动编辑器（体积、输入法、性能都是负担），
 * 预览只需要「看得清、能复制、能换行」，所以高亮交给宿主注入的轻量实现（prismjs/subset）。
 */

/** 超过这个行数就只渲染前面一段：手机上长文件一次性铺满 DOM 会直接卡死滚动。 */
const MAX_RENDER_LINES = 4000

type CodeViewProps = {
  text: string
  language: string
  /** 是否软换行（默认不换行，保持代码结构）。 */
  wrap?: boolean
  className?: string
}

export function CodeView({ text, language, wrap = false, className }: CodeViewProps) {
  const services = useFilePreview()
  const t = useFilePreviewT()

  const lines = useMemo(() => text.split('\n'), [text])
  const truncated = lines.length > MAX_RENDER_LINES
  const visibleText = useMemo(() => (truncated ? lines.slice(0, MAX_RENDER_LINES).join('\n') : text), [lines, text, truncated])

  // 行号用独立 gutter 而不是每行一个 DOM：多行 token（块注释、多行字符串）会让
  // 逐行高亮切坏 HTML，整块高亮 + 定行高对齐才既正确又不抖。
  const lineNumbers = useMemo(() => {
    const count = truncated ? MAX_RENDER_LINES : lines.length
    return Array.from({ length: count }, (_, index) => index + 1)
  }, [lines.length, truncated])

  const highlighted = useMemo(() => {
    if (!services.highlightCode || language === 'text' || !text) return null
    try {
      return services.highlightCode(visibleText, language)
    } catch {
      return null
    }
  }, [language, services, text, visibleText])

  return (
    <div className={className ? `fpv-code ${className}` : 'fpv-code'}>
      <div className="fpv-code-scroll">
        <div className="fpv-code-gutter" aria-hidden>
          {lineNumbers.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: 高亮的 HTML 来自宿主注入的 highlighter（先转义再加 token span），不是原始用户内容 */}
        <pre className={wrap ? 'fpv-code-pre is-wrap' : 'fpv-code-pre'}>{highlighted ? <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: highlighted }} /> : <code className={`language-${language}`}>{visibleText}</code>}</pre>
      </div>
      {truncated ? <div className="fpv-note">{t('filePreview.truncatedHint')}</div> : null}
    </div>
  )
}
