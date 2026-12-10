import type { PlanItem, PlanProgress } from '../lib/agentPlan'
import { CheckIcon, ListTodoIcon } from './icons'
import { Sheet } from './Sheet'

/**
 * 执行计划入口：桌面上是输入框上方的计划条 + 弹出清单，手机上收成输入卡上方、与输入框隔开的
 * 计划 chip，点开是一张只读清单。计划本身由 Agent 用 `update_plan` 维护，手机上不提供改写入口——
 * 要改就在对话框里直接说，避免手机绕过电脑上的权威运行状态。
 */
export function PlanChip({ progress, active, onOpen }: { progress: PlanProgress; active: boolean; onOpen: () => void }) {
  const { done, total, current, allDone } = progress
  return (
    <button type="button" className="chip chip-soft plan-chip" aria-label="查看执行计划" onClick={onOpen}>
      <ListTodoIcon size={12} />
      <span className="plan-chip-count">
        计划 {done}/{total}
      </span>
      {active ? null : <span className="plan-chip-tag">上一轮</span>}
      {current ? <span className="plan-chip-current">{current.content}</span> : allDone ? <span className="plan-chip-current">全部完成</span> : null}
    </button>
  )
}

function PlanMark({ status, active }: { status: PlanItem['status']; active: boolean }) {
  if (status === 'done') {
    return (
      <span className="plan-mark plan-mark-done" aria-hidden="true">
        <CheckIcon size={9} />
      </span>
    )
  }
  if (status === 'in_progress') {
    // 只有这一轮还在跑时才脉冲；结束后换成静止的点，避免看起来仍在执行。
    return <span className={active ? 'plan-mark plan-mark-progress pulse' : 'plan-mark plan-mark-progress'} aria-hidden="true" />
  }
  return <span className="plan-mark plan-mark-pending" aria-hidden="true" />
}

export function PlanSheet({ open, plan, active, onClose }: { open: boolean; plan: PlanItem[] | null; active: boolean; onClose: () => void }) {
  if (!plan || plan.length === 0) return null
  const done = plan.filter((item) => item.status === 'done').length
  const percent = Math.round((done / plan.length) * 100)
  return (
    <Sheet open={open} title="执行计划" onClose={onClose}>
      <div className="stack">
        <div className="plan-summary">
          <b>
            {done}/{plan.length} 已完成
          </b>
          <span>{active ? '进行中' : '上一轮的计划'}</span>
        </div>
        <div className="plan-bar" role="presentation">
          <span style={{ width: `${percent}%` }} />
        </div>
        <div className="plan-list">
          {plan.map((item, index) => (
            <div key={`${item.content}-${index}`} className={item.status === 'done' ? 'plan-row plan-row-done' : 'plan-row'}>
              <PlanMark status={item.status} active={active} />
              <span className="plan-text">{item.content}</span>
            </div>
          ))}
        </div>
        <p className="tiny-note">
          <ListTodoIcon size={12} /> 计划由 Agent 在执行中自己维护；要调整就在对话框里说一句，手机上不直接改。
        </p>
      </div>
    </Sheet>
  )
}
