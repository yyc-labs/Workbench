import { memo, type RefObject, useCallback, useEffect, useState } from 'react'
import type { AgentUiMessage, AgentUiToolInfo, AgentTurnSegmentMeta as SharedTurnSegmentMeta } from '../../../../../packages/agent-ui/src'
import { AgentTurnSegment as SharedTurnSegment } from '../../../../../packages/agent-ui/src/AgentTurnSegment'
import type { LocalAgentMessage, LocalAgentToolInfo } from '../../../shared/localAgent/types'
import type { createMarkdownComponents } from '../code/code.markdown'
import { MarkdownPreviewSurface } from '../code/MarkdownPreviewSurface'
import { rehypeStreamTail, STREAM_TAIL_SETTLE_MS } from './agent.streamTail'
import { useAgentBodyFileLinkMarkdown } from './useAgentBodyFileLinks'

type MarkdownComponents = ReturnType<typeof createMarkdownComponents>

/** 插件数组保持同一引用，避免 settling 阶段触发 Markdown 重新解析、把尾部 span 重新挂载。 */
const STREAM_TAIL_REHYPE_PLUGINS = [rehypeStreamTail]

/** 桌面专用 Markdown 包装：文件引用识别、富预览与尾部渐隐仍留在宿主侧。 */
const AssistantMarkdown = memo(function AssistantMarkdown({ content, components, projectPath, previewRootRef, streaming }: { content: string; components: MarkdownComponents; projectPath: string; previewRootRef: RefObject<HTMLDivElement | null>; streaming: boolean }) {
  const linkedContent = useAgentBodyFileLinkMarkdown(projectPath, content)
  const [tailPhase, setTailPhase] = useState<'active' | 'settling' | 'off'>(streaming ? 'active' : 'off')

  // 结束后先保留 span 让 CSS 把渐隐平滑收回实色，再卸载；重新开始流式则立即恢复。
  useEffect(() => {
    if (streaming) {
      setTailPhase('active')
      return
    }
    setTailPhase((current) => (current === 'active' ? 'settling' : current))
    const timer = setTimeout(() => setTailPhase('off'), STREAM_TAIL_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [streaming])

  const extraRehypePlugins = tailPhase === 'off' ? undefined : STREAM_TAIL_REHYPE_PLUGINS
  return (
    <article className={`agent-markdown code-markdown-content text-sm leading-7 text-[color:var(--color-foreground)] ${tailPhase === 'settling' ? 'agent-stream-tail-settling' : ''}`}>
      <MarkdownPreviewSurface components={components} content={linkedContent} previewRootRef={previewRootRef} extraRehypePlugins={extraRehypePlugins} />
    </article>
  )
})

export type AgentTurnSegmentMeta = SharedTurnSegmentMeta

type AgentTurnSegmentProps = {
  messages: LocalAgentMessage[]
  components: MarkdownComponents
  projectPath: string
  previewRootRef: RefObject<HTMLDivElement | null>
  trailing: boolean
  live: boolean
  streamTool: LocalAgentToolInfo | null
  pinnedToBottom?: boolean
  meta?: AgentTurnSegmentMeta | null
  running?: boolean
  segmentDurationMs?: number | null
  showTurnTotal?: boolean
  forceMeta?: boolean
}

/**
 * 桌面对接层：只负责把富 Markdown 渲染器交给共享分段组件，其余结构与移动端完全同源。
 */
export const AgentTurnSegment = memo(function AgentTurnSegment(props: AgentTurnSegmentProps) {
  const { components, projectPath, previewRootRef } = props
  // Markdown 组件仍由 AgentConversation 构造：文件引用点击等事件保持原链路。
  const renderMarkdown = useCallback(({ content, streaming }: { content: string; streaming: boolean }) => <AssistantMarkdown content={content} components={components} projectPath={projectPath} previewRootRef={previewRootRef} streaming={streaming} />, [components, projectPath, previewRootRef])
  return (
    <SharedTurnSegment
      messages={props.messages as unknown as AgentUiMessage[]}
      streamTool={props.streamTool as unknown as AgentUiToolInfo | null}
      meta={props.meta}
      running={props.running}
      trailing={props.trailing}
      live={props.live}
      pinnedToBottom={props.pinnedToBottom}
      segmentDurationMs={props.segmentDurationMs}
      showTurnTotal={props.showTurnTotal}
      forceMeta={props.forceMeta}
      renderMarkdown={renderMarkdown}
    />
  )
})
