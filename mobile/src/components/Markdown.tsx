import { Component, memo, type ReactNode, useMemo } from 'react'
import { FilePreviewProvider, type FilePreviewServices, MarkdownView } from 'workbench-file-preview'
import { highlightCode } from '../lib/highlight'
import { useColorScheme } from '../lib/useColorScheme'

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

type MarkdownProps = {
  text: string
  /** 项目内相对链接的出口（手机上落到文件页的预览）。不提供时只吃掉点击，不让 WebView 导航走。 */
  onOpenFile?: (path: string) => void
}

/**
 * 会话正文的 Markdown 渲染：直接复用共享预览包的 `MarkdownView`。
 *
 * 为什么不在这里自带一份 react-markdown 组件表：手机端文件预览（FilesPage）已经和桌面共用同一套
 * 解析管线（GFM + box 表格/流程图 + Mermaid + 内联 SVG + KaTeX）。聊天页再维护第二份，同一条回复在
 * 「文件页」和「会话页」就会长得不一样，修一处还得记住修两处。
 *
 * 这里只注入宿主能力（语法高亮用手机上已有的 prismjs、主题跟随系统深浅色），
 * 排版差异全部交给 CSS（app.css 的 `.msg-ai` 段）：聊天页的滚动容器是 `.chat-scroll`，
 * 所以要把「整篇文档」那层的滚动、最大宽度与内边距收掉。
 */
export const Markdown = memo(function Markdown({ text, onOpenFile }: MarkdownProps) {
  const theme = useColorScheme()
  const services = useMemo<FilePreviewServices>(
    () => ({
      // 共享包自带中文兜底文案，宿主没接 i18n 时回落 key 即可。
      t: (key) => key,
      theme,
      highlightCode,
      onOpenFile: onOpenFile ?? (() => {}),
      // Capacitor 会把 window.open 交给系统浏览器；站内相对链接在会话正文里没有落点，
      // 交给上面的 onOpenFile 处理，其余一律外抛。
      onOpenExternal: (url: string) => {
        window.open(url, '_blank', 'noreferrer,noopener')
      },
    }),
    [onOpenFile, theme],
  )

  return (
    <div className="msg-ai">
      <MarkdownBoundary text={text}>
        <FilePreviewProvider services={services}>
          <MarkdownView text={text} themeMode={theme} />
        </FilePreviewProvider>
      </MarkdownBoundary>
    </div>
  )
})
