import { useEffect } from 'react'
import { useAppStore } from '../state/appStore'

/**
 * 子 Agent 轨迹（只读）：按 transcriptPath 从电脑拉一次，之后复用缓存。
 * 轨迹不进模型上下文，这里只是回看；拿不到（越界/过大/离线）就给一句说明，不报错。
 */
export function SubagentTraceView({ path }: { path: string }) {
  const trace = useAppStore((state) => state.subagentTraces[path])
  const status = useAppStore((state) => state.status)
  const load = useAppStore((state) => state.actions.loadSubagentTrace)

  useEffect(() => {
    void load(path)
  }, [load, path])

  if (!trace) {
    return (
      <div className="subagent-trace">
        <div className="tiny-note">{status.status === 'ready' ? '正在读取轨迹…' : '未连接电脑，轨迹暂时看不到。'}</div>
      </div>
    )
  }

  if ('unsupportedReason' in trace) {
    return (
      <div className="subagent-trace">
        <div className="tiny-note">{trace.unsupportedReason === 'size-limit' ? '轨迹太大，请在电脑上查看。' : '轨迹已不存在（可能已被清理）。'}</div>
      </div>
    )
  }

  if (trace.messages.length === 0) {
    return (
      <div className="subagent-trace">
        <div className="tiny-note">这次子 Agent 还没有产出步骤。</div>
      </div>
    )
  }

  return (
    <div className="subagent-trace">
      {trace.goal ? (
        <div className="subagent-goal">
          <span>目标</span>
          <b>{trace.goal}</b>
        </div>
      ) : null}
      {trace.messages.map((message) => {
        const text = message.content.trim()
        if (!text && !message.toolName) return null
        return (
          <div key={message.id} className={`subagent-step subagent-step-${message.role}`}>
            <span className="subagent-role">{message.toolName ? message.toolName : message.role === 'user' ? '输入' : message.role === 'assistant' ? '输出' : '记录'}</span>
            <span className="subagent-text">{firstLines(text, 6)}</span>
          </div>
        )
      })}
    </div>
  )
}

/** 单步只留前几行：轨迹是回看用，不是正文阅读器。 */
function firstLines(text: string, maxLines: number): string {
  const lines = text.split('\n').slice(0, maxLines)
  const merged = lines.join('\n')
  return text.split('\n').length > maxLines ? `${merged}\n…` : merged
}
