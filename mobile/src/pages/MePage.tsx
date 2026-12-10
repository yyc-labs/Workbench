import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ConnPill } from '../components/ConnPill'
import { BellIcon, CheckIcon, DatabaseIcon, KeyIcon, LockIcon, MonitorIcon } from '../components/icons'
import { PullToRefresh } from '../components/PullToRefresh'
import { notificationsEnabled, prepareNotifications, setNotificationsEnabled } from '../lib/notifications'
import { useAppStore } from '../state/appStore'

const READ_SCOPE_LABELS: Array<{ scope: string; label: string }> = [
  { scope: 'system:read', label: '查看系统状态' },
  { scope: 'project:read', label: '查看项目' },
  { scope: 'project:files:read', label: '读取项目文件（只读）' },
  { scope: 'agent:read', label: '查看会话与运行状态' },
  { scope: 'transcript:read', label: '查看消息正文' },
  { scope: 'agent:send', label: '发送消息与插话' },
  { scope: 'agent:cancel', label: '停止任务' },
  { scope: 'approval:read', label: '查看审批' },
  { scope: 'approval:respond', label: '响应普通审批' },
]

export function MePage() {
  const navigate = useNavigate()
  const link = useAppStore((state) => state.link)
  const status = useAppStore((state) => state.status)
  const scopes = useAppStore((state) => state.scopes)
  const actions = useAppStore((state) => state.actions)
  const hostStatus = useAppStore((state) => state.hostStatus)
  const [notifyOn, setNotifyOn] = useState(() => notificationsEnabled())

  // 进页面拉一次电脑侧状态；连上时也补一次（重连后状态才能对得上）。
  useEffect(() => {
    if (status.status === 'ready') void actions.loadHostStatus()
  }, [actions, status.status])

  /**
   * 下拉同步：会话/项目快照和「这台电脑」的状态一起重拉。
   * 原来这张卡片右上角挂着一个很小的「刷新」链接，现在并进下拉——同一个动作，不必再占一个热区。
   */
  const refreshMe = useCallback(async () => {
    const synced = await actions.syncNow()
    if (synced) await actions.loadHostStatus()
    return synced
  }, [actions])

  return (
    <div className="screen">
      <PullToRefresh className="screen-body with-tabs" onRefresh={refreshMe}>
        <div className="stack" style={{ paddingTop: 8 }}>
          <ConnPill />
          <h2 className="screen-title">我的</h2>

          <div className="card pad-card">
            <div className="conn-row">
              <span className="dev-avatar">
                <MonitorIcon size={21} />
              </span>
              <div className="host-main">
                <div className="dev-name">{link ? `Workbench · ${link.hostId.slice(0, 6)}` : '未配对电脑'}</div>
                <div className="dev-meta">{link ? `${link.ip}:${link.port}` : '请先扫码或手动配对'}</div>
              </div>
              <span className={`chip ${status.status === 'ready' ? 'chip-ok' : 'chip-soft'}`}>{status.status === 'ready' ? '已连接' : status.status === 'connecting' || status.status === 'authenticating' ? '连接中' : '已断开'}</span>
            </div>
            <div className="stat-row">
              <div>
                <b>{status.latencyMs ?? 0} ms</b>
                <span>延迟</span>
              </div>
              <div>
                <b>30 s</b>
                <span>心跳</span>
              </div>
              <div>
                <b>TLS 1.3</b>
                <span>加密</span>
              </div>
            </div>
            <div className="conn-foot">
              <LockIcon size={13} />
              指纹已固定 · SPKI SHA-256
              {status.status === 'ready' ? (
                <button type="button" className="danger-text" onClick={() => actions.disconnect()}>
                  断开
                </button>
              ) : (
                <button type="button" className="link" style={{ marginLeft: 'auto' }} onClick={() => navigate('/connect')}>
                  连接
                </button>
              )}
            </div>
          </div>

          <div className="card pad-card">
            <div className="card-title" style={{ marginBottom: 8 }}>
              这台电脑
            </div>
            {hostStatus ? (
              <>
                <div className="host-main" style={{ textAlign: 'left', marginBottom: 10 }}>
                  <b>{hostStatus.hostName}</b>
                  <span>
                    {hostStatus.platform}
                    {hostStatus.appVersion ? ` · Workbench ${hostStatus.appVersion}` : ''} · 已运行 {formatUptime(hostStatus.uptimeSec)}
                  </span>
                </div>
                <div className="stat-row">
                  <div>
                    <b>{hostStatus.runningRuns}</b>
                    <span>运行中任务</span>
                  </div>
                  <div>
                    <b>{hostStatus.activeSessions}</b>
                    <span>已连设备</span>
                  </div>
                  <div>
                    <b>{clockSkewLabel(hostStatus)}</b>
                    <span>时钟差</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="empty" style={{ padding: '10px 0' }}>
                {status.status === 'ready' ? '正在读取电脑状态…' : '未连接电脑，暂无状态。'}
              </div>
            )}
          </div>

          <div className="card pad-card">
            <div className="card-title">本机权限</div>
            <div className="card-sub">配对时由电脑端分配，修改与撤销都在电脑</div>
            <div className="perm">
              {READ_SCOPE_LABELS.map((item) => {
                const granted = scopes.includes(item.scope)
                return (
                  <div key={item.scope} className="perm-row">
                    <span className={`check${granted ? '' : ' off'}`}>{granted ? <CheckIcon size={9} /> : null}</span>
                    {item.label}
                  </div>
                )
              })}
            </div>
            <div className="perm-note">高危审批始终需要电脑确认；不存在系统级 Shell 权限。</div>
          </div>

          <button type="button" className="card sec-card" onClick={() => navigate('/me/data')}>
            <span className="sec-ic">
              <DatabaseIcon size={17} />
            </span>
            <div className="host-main" style={{ textAlign: 'left' }}>
              <b>本地数据</b>
              <span>占用、按会话清理与压缩存储</span>
            </div>
          </button>

          {/* 后台通知：默认开，关掉后只留前台页内横幅。 */}
          <button
            type="button"
            className="card sec-card"
            onClick={() => {
              const next = !notifyOn
              setNotifyOn(next)
              setNotificationsEnabled(next)
              if (next) void prepareNotifications()
            }}
          >
            <span className="sec-ic">
              <BellIcon size={17} />
            </span>
            <div className="host-main" style={{ textAlign: 'left' }}>
              <b>后台通知</b>
              <span>{notifyOn ? '审批与运行结束会弹系统通知' : '已关闭，仅前台提醒'}</span>
            </div>
            <span className={`chip ${notifyOn ? 'chip-ok' : 'chip-soft'}`}>{notifyOn ? '开' : '关'}</span>
          </button>

          <div className="card sec-card">
            <span className="sec-ic">
              <KeyIcon size={17} />
            </span>
            <div>
              <b>设备密钥 P-256</b>
              <span>驻系统安全区，私钥不出本机</span>
            </div>
          </div>

          <button
            type="button"
            className="danger-row"
            onClick={() => {
              if (!link) return
              actions.forgetLink(link)
              actions.disconnect()
              navigate('/connect', { replace: true })
            }}
            disabled={!link}
          >
            取消与此电脑的配对
          </button>
          <p className="tiny-note" style={{ textAlign: 'center' }}>
            仅同一 Wi-Fi 可用；退到后台可能断开，回前台自动重连。下拉可重新同步状态。
          </p>
        </div>
      </PullToRefresh>
    </div>
  )
}

function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '不到 1 分钟'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时`
  return `${Math.floor(hours / 24)} 天`
}

/** 电脑时钟与手机时钟的差：桌面回 serverTime，手机收到时记本地时间，只用于解释倒计时类偏差。 */
function clockSkewLabel(host: { serverTime: number; receivedAt: number }): string {
  const skewMs = Math.round(host.serverTime - host.receivedAt)
  if (Math.abs(skewMs) < 2000) return '基本一致'
  return `${skewMs > 0 ? '+' : ''}${Math.round(skewMs / 1000)} s`
}
