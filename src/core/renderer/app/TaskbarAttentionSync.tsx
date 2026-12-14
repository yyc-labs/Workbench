import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useI18n } from '../i18n'
import { isDemoApproval } from '../lib/agentDemo'
import { agentThreadKey } from '../lib/agentThreadKeys'
import { useAppStore } from '../stores/appStore'
import { activeAgentRuntimeThreadKey } from '../stores/appStore.agentRuntimeSlice'

function isAgentPath(pathname: string): boolean {
  return pathname === '/agents' || /^\/project\/[^/]+\/agent\/?$/.test(pathname)
}

const BADGE_SIZE = 64
/** Windows 任务栏 overlay 是 16px 小图，数字要尽量粗、对比要稳。 */
function drawBadge(count: number): string | null {
  const canvas = document.createElement('canvas')
  canvas.width = BADGE_SIZE
  canvas.height = BADGE_SIZE
  const context = canvas.getContext('2d')
  if (!context) return null

  const primary = getComputedStyle(document.documentElement).getPropertyValue('--color-primary').trim() || '#0a84ff'
  context.clearRect(0, 0, BADGE_SIZE, BADGE_SIZE)
  // 白色描边保证在深浅任务栏上都清晰可辨。
  context.beginPath()
  context.arc(32, 32, 30, 0, Math.PI * 2)
  context.fillStyle = 'rgba(255, 255, 255, 0.94)'
  context.fill()
  context.beginPath()
  context.arc(32, 32, 27, 0, Math.PI * 2)
  context.fillStyle = primary
  context.fill()

  const label = count > 99 ? '99+' : String(count)
  const fontSize = label.length > 2 ? 26 : label.length === 2 ? 32 : 40
  context.fillStyle = '#ffffff'
  context.font = `600 ${fontSize}px "Segoe UI", system-ui, sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(label, 32, 34)
  return canvas.toDataURL('image/png')
}

/**
 * 任务栏注意力同步：
 * - 角标数字 = 待处理的审批/提问 + 未看过的完成运行；
 * - 完成运行按会话收纳，打开对应会话即整体扣除；
 * - 数字由渲染层画成 PNG，交给主进程盖 Windows overlay 图标。
 */
export function TaskbarAttentionSync() {
  const { t } = useI18n()
  const location = useLocation()
  const approvalRequests = useAppStore((s) => s.approvalRequests)
  const viewedThreadKey = useAppStore(activeAgentRuntimeThreadKey)
  const unreadByThread = useAppStore((s) => s.agentUnreadRunsByThread)
  const markAgentRunUnread = useAppStore((s) => s.markAgentRunUnread)
  const clearAgentUnreadThread = useAppStore((s) => s.clearAgentUnreadThread)

  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const viewedThreadKeyRef = useRef(viewedThreadKey)
  viewedThreadKeyRef.current = viewedThreadKey
  const markRef = useRef(markAgentRunUnread)
  markRef.current = markAgentRunUnread

  useEffect(() => {
    return window.electronAPI.onAgentRuntimeEvent((payload) => {
      // 本机 Agent 的轮次终态：成功/失败才提醒（取消、撤销不打扰）。
      if (payload.kind !== 'event' || payload.sessionRef.agentId !== 'native') return
      if (payload.event.type !== 'turn-updated') return
      const turn = payload.event.turn
      if (turn.status !== 'completed' && turn.status !== 'failed') return
      const threadKey = agentThreadKey(payload.sessionRef.projectId ?? '', payload.sessionRef.sessionId)
      // 正在看（页面命中 + 窗口在前台）就不打扰；其它会话、后台运行都累计未读。
      const onScreen = isAgentPath(pathnameRef.current) && viewedThreadKeyRef.current === threadKey && document.visibilityState === 'visible' && document.hasFocus()
      if (onScreen) return
      // 同一次终态重复广播用 finish 时间收敛成一条；同一会话的不同轮次仍分别累计。
      markRef.current(threadKey, `${payload.sessionRef.sessionId}:${turn.finishedAt}`)
    })
  }, [])

  // 打开某个会话即视为看过：该会话累计的未读一次扣完。
  useEffect(() => {
    if (!isAgentPath(location.pathname) || !viewedThreadKey) return
    if (!(viewedThreadKey in unreadByThread)) return
    clearAgentUnreadThread(viewedThreadKey)
  }, [location.pathname, viewedThreadKey, unreadByThread, clearAgentUnreadThread])

  // 从后台切回来时，正在看的会话同样算「已查看」。
  useEffect(() => {
    const clearViewed = () => {
      const threadKey = viewedThreadKeyRef.current
      if (!threadKey || !isAgentPath(pathnameRef.current)) return
      if (document.visibilityState !== 'visible') return
      clearAgentUnreadThread(threadKey)
    }
    window.addEventListener('focus', clearViewed)
    document.addEventListener('visibilitychange', clearViewed)
    return () => {
      window.removeEventListener('focus', clearViewed)
      document.removeEventListener('visibilitychange', clearViewed)
    }
  }, [clearAgentUnreadThread])

  const pendingApprovals = approvalRequests.reduce((sum, request) => (isDemoApproval(request) ? sum : sum + 1), 0)
  const unreadCompletions = Object.values(unreadByThread).reduce((sum, runs) => sum + runs.length, 0)
  const count = pendingApprovals + unreadCompletions

  useEffect(() => {
    if (count <= 0) {
      void window.electronAPI.setTaskbarBadge({ count: 0, dataUrl: null })
      return
    }
    const dataUrl = drawBadge(count)
    void window.electronAPI.setTaskbarBadge({ count, dataUrl, description: t('localAgent.approval.taskbarBadge', { count: String(count) }) })
  }, [count, t])

  return null
}
