import { type ComponentProps, type ComponentType, memo, Profiler, type RefObject, useDeferredValue, useEffect, useMemo } from 'react'
import ReactMarkdown, { type Components, type ExtraProps } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkMath from 'remark-math'
import type { PluggableList } from 'unified'
import { MARKDOWN_BASE_REMARK_PLUGINS } from './code.markdownInlineSvg'
import { transformMarkdownUrl } from './code.markdownUrls'
import { MarkdownPreviewVisibilityProvider } from './code.markdownVisibility'
import { isMarkdownPreviewPerformanceDebugEnabled, markMarkdownPreviewPerformance, observeMarkdownPreviewLongTasks, reportMarkdownPreviewCommit } from './markdownPreviewPerformance'
import 'katex/dist/katex.min.css'

const MARKDOWN_REMARK_PLUGINS = [...MARKDOWN_BASE_REMARK_PLUGINS, remarkMath]
const MARKDOWN_REHYPE_PLUGINS: PluggableList = [rehypeKatex]

type MarkdownPreviewSurfaceProps = {
  components: Components
  content: string
  forceRenderAllBlocks?: boolean
  previewRootRef: RefObject<Element | null>
  /** 页面定制的额外 rehype 插件（例如 Agent 流式尾部渐变）。 */
  extraRehypePlugins?: PluggableList
}

export const MarkdownPreviewSurface = memo(function MarkdownPreviewSurface({ components, content, forceRenderAllBlocks = false, previewRootRef, extraRehypePlugins }: MarkdownPreviewSurfaceProps) {
  const deferredContent = useDeferredValue(content)
  const previewComponents = useMemo<Components>(() => {
    const TableComponent = components.table as ComponentType<ComponentProps<'table'> & ExtraProps> | undefined
    return {
      ...components,
      table({ node, ...props }: ComponentProps<'table'> & ExtraProps) {
        return <div className="code-markdown-table-scroll">{TableComponent ? <TableComponent node={node} {...props} /> : <table {...props} />}</div>
      },
    }
  }, [components])
  const rehypePlugins = useMemo<PluggableList>(() => (extraRehypePlugins && extraRehypePlugins.length > 0 ? [...MARKDOWN_REHYPE_PLUGINS, ...extraRehypePlugins] : MARKDOWN_REHYPE_PLUGINS), [extraRehypePlugins])

  useEffect(() => {
    markMarkdownPreviewPerformance('preview.first-paint')
  }, [deferredContent])

  useEffect(() => {
    if (!isMarkdownPreviewPerformanceDebugEnabled()) return
    return observeMarkdownPreviewLongTasks()
  }, [])

  return (
    <Profiler id="code-markdown-preview" onRender={reportMarkdownPreviewCommit}>
      <MarkdownPreviewVisibilityProvider forceRenderAllBlocks={forceRenderAllBlocks} rootRef={previewRootRef}>
        <ReactMarkdown remarkPlugins={MARKDOWN_REMARK_PLUGINS} rehypePlugins={rehypePlugins} components={previewComponents} urlTransform={transformMarkdownUrl}>
          {deferredContent}
        </ReactMarkdown>
      </MarkdownPreviewVisibilityProvider>
    </Profiler>
  )
})
