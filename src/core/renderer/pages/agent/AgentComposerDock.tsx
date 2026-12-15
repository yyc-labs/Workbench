import { type ReactNode } from 'react'
import type { LocalAgentBrowserStatus } from '../../../shared/browserAgent/types'
import type { LocalAgentPlanItem } from '../../../shared/localAgent/types'
import { selectThreadBrowserTabs } from '../../hooks/useAgentBrowserStatus'
import { AgentBrowserPill } from './AgentBrowserPill'
import { AgentPlanBar } from './AgentPlanBar'

type AgentComposerDockProps = {
  /** 当前会话：浏览器条只显示本会话打开的标签页。 */
  threadId: string | null
  plan: LocalAgentPlanItem[] | null
  /** 计划所属 run 是否仍在跑：结束后保留计划条，只标注「上一轮」。 */
  planActive: boolean
  /** 页面统一订阅的浏览器快照：布局要先知道有没有标签页才能决定排布。 */
  browserStatus: LocalAgentBrowserStatus | null
  /** 排队卡：和左侧计划/浏览器同一行，放右栏。 */
  sendQueue: ReactNode
  /** 输入框区域：其它分支共用同一份 composer，dock 只负责面板与输入框的排布。 */
  composer: ReactNode
}

/**
 * 输入框上方的面板区：左边计划 + 浏览器，右边排队卡。
 *
 * 只要任意一边有内容就固定左右排布（空的一栏留白），两栏各自限定最大宽度——
 * 一边内容变长只在自己那一栏里截断，不会把另一栏挤窄或盖住；队列默认分到更宽的一份。
 *
 * 排队卡本身由页面拼（队列真相在主进程，数据与动作都在那边），这里只管排布。
 */
export function AgentComposerDock({ threadId, plan, planActive, browserStatus, sendQueue, composer }: AgentComposerDockProps) {
  const browserTabs = selectThreadBrowserTabs(browserStatus, threadId)
  const hasPlan = Boolean(plan && plan.length > 0)
  const hasBrowser = browserTabs.length > 0
  const hasLeft = hasPlan || hasBrowser

  return (
    <>
      {hasLeft || sendQueue ? (
        <div className="mx-auto flex w-full max-w-[840px] min-w-0 items-end gap-2.5 pb-2">
          <div className="flex min-w-0 max-w-[340px] flex-1 flex-col gap-1.5">
            {plan && plan.length > 0 ? <AgentPlanBar plan={plan} active={planActive} /> : null}
            {hasBrowser ? <AgentBrowserPill threadId={threadId} status={browserStatus} /> : null}
          </div>
          <div className="flex min-w-0 max-w-[500px] flex-[1.4] flex-col gap-1.5">{sendQueue}</div>
        </div>
      ) : null}
      {composer}
    </>
  )
}
