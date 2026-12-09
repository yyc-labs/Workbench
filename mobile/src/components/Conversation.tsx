import { useState } from 'react'
import { formatElapsed } from '../lib/format'
import type { ChatMessage, ToolView } from '../state/appStore'
import { CheckIcon, ChevronUpIcon, CloseIcon, WorkIcon } from './icons'
import { Markdown } from './Markdown'

type Block = {
  key: string
  kind: 'user' | 'ai' | 'work' | 'system'
  items: ChatMessage[]
}

function buildBlocks(messages: ChatMessage[]): Block[] {
  const blocks: Block[] = []
  let currentWork: ChatMessage[] = []
  const flushWork = () => {
    if (currentWork.length === 0) return
    blocks.push({ key: `work-${currentWork[0].id}`, kind: 'work', items: currentWork })
    currentWork = []
  }
  for (const message of messages) {
    const isWork = message.role === 'tool' || (message.role === 'assistant' && !message.content.trim() && Boolean(message.reasoning || message.tool))
    if (isWork) {
      currentWork.push(message)
      continue
    }
    flushWork()
    if (message.role === 'user') blocks.push({ key: message.id, kind: 'user', items: [message] })
    else if (message.role === 'system') blocks.push({ key: message.id, kind: 'system', items: [message] })
    else blocks.push({ key: message.id, kind: 'ai', items: [message] })
  }
  flushWork()
  return blocks
}

const TOOL_VERBS: Record<string, string> = {
  read_file: '读取',
  list_files: '列出',
  search_files: '搜索',
  grep: '搜索',
  rg: '搜索',
  run_command: '执行',
  write_file: '写入',
  replace_in_file: '修改',
  update_plan: '更新计划',
  read_image: '查看图片',
  web_search: '搜索网页',
  browser_snapshot: '读取页面',
}

function toolVerb(tool: ToolView): string {
  return TOOL_VERBS[tool.name] ?? tool.name
}

function ToolRow({ tool }: { tool: ToolView }) {
  const running = tool.status === 'running' || tool.status === 'pending'
  const failed = tool.status === 'failed' || tool.status === 'cancelled' || tool.status === 'timeout'
  return (
    <div className="tool-row">
      {running ? <span className="spin" /> : failed ? <CloseIcon className="fail-ic" size={12} /> : <CheckIcon className="ok-ic" size={12} />}
      <span>{toolVerb(tool)}</span>
      <span className="mono ellipsis">{tool.target || tool.summary || ''}</span>
      {running ? <span className="tool-run">运行中</span> : null}
    </div>
  )
}

function WorkBlock({ block, active }: { block: Block; active: boolean }) {
  const [open, setOpen] = useState(active)
  const reasons = block.items.map((item) => item.reasoning).filter((value): value is string => Boolean(value && value.trim()))
  const tools = block.items.map((item) => item.tool).filter((value): value is ToolView => Boolean(value))
  const first = block.items[0]
  const last = block.items[block.items.length - 1]
  const elapsed = formatElapsed(first.createdAt, active ? null : last.createdAt)
  return (
    <div className="card work">
      <button type="button" className="work-head" onClick={() => setOpen((value) => !value)}>
        <WorkIcon size={15} />
        <span>工作过程</span>
        <span className="work-time">{active ? `已运行 ${elapsed}` : elapsed}</span>
        <ChevronUpIcon className="chev" size={13} style={{ transform: open ? 'none' : 'rotate(180deg)' }} />
      </button>
      {open ? (
        <>
          {reasons.length > 0 ? <div className="reason">{reasons.join('\n')}</div> : null}
          {tools.length > 0 ? (
            <div className="tools">
              {tools.map((tool, index) => (
                <ToolRow key={`${block.key}-tool-${index}`} tool={tool} />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

export function Conversation({ messages, deltas, activeRunId }: { messages: ChatMessage[]; deltas: Record<string, { content: string; reasoning?: string }>; activeRunId?: string | null }) {
  const blocks = buildBlocks(messages)
  const deltaList = Object.entries(deltas).filter(([, value]) => value.content.trim().length > 0)
  return (
    <>
      {blocks.length === 0 && deltaList.length === 0 ? <div className="day">还没有消息</div> : null}
      {blocks.map((block) => {
        if (block.kind === 'user') {
          return (
            <div key={block.key} className="msg-user">
              <div className="bubble">{block.items[0].content}</div>
            </div>
          )
        }
        if (block.kind === 'system') {
          return (
            <div key={block.key} className="day">
              {block.items[0].content || '上下文已压缩'}
            </div>
          )
        }
        if (block.kind === 'work') {
          const active = Boolean(activeRunId && block.items.some((item) => item.runId === activeRunId))
          return <WorkBlock key={block.key} block={block} active={active} />
        }
        return <Markdown key={block.key} text={block.items[0].content} />
      })}
      {deltaList.map(([id, delta]) => (
        <div key={`delta-${id}`}>
          {delta.reasoning ? <div className="reason">{delta.reasoning}</div> : null}
          <Markdown text={delta.content} />
        </div>
      ))}
    </>
  )
}
