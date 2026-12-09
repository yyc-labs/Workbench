import { Component, isValidElement, memo, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import 'katex/dist/katex.min.css'
import { CodeBlock } from './CodeBlock'

/** 插件数组保持同一引用，避免每次渲染都让 react-markdown 重建解析管线。 */
const REMARK_PLUGINS = [remarkGfm, remarkMath]
const REHYPE_PLUGINS = [rehypeKatex]

const EXTERNAL_URL = /^(https?:|mailto:)/i

function toPlainText(node: ReactNode): string {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(toPlainText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return toPlainText(node.props.children)
  return ''
}

type MarkdownBoundaryState = { failed: boolean }

/** 解析/渲染异常时降级成纯文本，避免一条消息把整个会话页打白（老 WebView 尤其需要这层兜底）。 */
class MarkdownBoundary extends Component<{ text: string; children: ReactNode }, MarkdownBoundaryState> {
  state: MarkdownBoundaryState = { failed: false }

  static getDerivedStateFromError(): MarkdownBoundaryState {
    return { failed: true }
  }

  componentDidCatch(error: unknown): void {
    console.warn('[markdown] 渲染失败，已降级为纯文本', error)
  }

  render(): ReactNode {
    if (this.state.failed) return <pre className="md-plain">{this.props.text}</pre>
    return this.props.children
  }
}

const COMPONENTS: Components = {
  a({ href, children }) {
    // Capacitor 会把外链交给系统浏览器；站内相对链接/锚点在会话正文里没有落点，降级成普通文本。
    if (!href || !EXTERNAL_URL.test(href)) return <span className="md-link-plain">{children}</span>
    return (
      <a href={href} rel="noreferrer noopener">
        {children}
      </a>
    )
  },
  table({ children }) {
    return (
      <div className="md-table">
        <table>{children}</table>
      </div>
    )
  },
  input({ checked }) {
    return <input type="checkbox" className="md-task-box" checked={Boolean(checked)} readOnly disabled />
  },
  pre({ children }) {
    const child = Array.isArray(children) ? children[0] : children
    if (!isValidElement<{ children?: ReactNode; className?: string }>(child)) {
      return <pre>{children}</pre>
    }
    const language = /language-([\w+#.-]+)/.exec(child.props.className ?? '')?.[1]
    // react-markdown 会给围栏代码尾部补一个换行，复制时需要去掉。
    return <CodeBlock language={language} code={toPlainText(child.props.children).replace(/\n$/, '')} />
  },
}

/**
 * 手机端会话正文的 Markdown 渲染：GFM（表格、任务列表、删除线、自动链接）+ 数学公式 + 代码高亮。
 * 只输出纯 CSS 类名，样式集中在 app.css 的 .msg-ai 段，深浅色都靠 token。
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="msg-ai">
      <MarkdownBoundary text={text}>
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} components={COMPONENTS}>
          {text}
        </ReactMarkdown>
      </MarkdownBoundary>
    </div>
  )
})
