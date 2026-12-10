import { Capacitor } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'

/**
 * 后台通知：审批到点、运行结束这类事件，手机不在前台时也能看到。
 *
 * 约束：
 * - 只在原生壳里发（Web 预览没有通知能力，也不该弹浏览器权限框）。
 * - 全部失败静默：通知发不出去不能影响审批与消息链路。
 * - 文案不含凭据与长正文（锁屏可见），只给会话标题、状态与命令首行。
 */

const NOTIFY_PREF_KEY = 'wb-notify-enabled'
const CHANNEL_ID = 'workbench-agent'
const MAX_BODY = 120

/** 用户开关：默认开启，关闭后前台退到后台也不再发通知。 */
export function notificationsEnabled(): boolean {
  try {
    return window.localStorage.getItem(NOTIFY_PREF_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setNotificationsEnabled(enabled: boolean): void {
  try {
    if (enabled) window.localStorage.removeItem(NOTIFY_PREF_KEY)
    else window.localStorage.setItem(NOTIFY_PREF_KEY, 'off')
  } catch {
    // 存不下就只在本次会话内生效。
  }
}

let channelReady = false
let permissionChecked = false

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform()
  } catch {
    return false
  }
}

/** 首次连接时调一次：建通知渠道并（必要时）申请权限。 */
export async function prepareNotifications(): Promise<void> {
  if (!isNative()) return
  try {
    if (!channelReady) {
      await LocalNotifications.createChannel({
        id: CHANNEL_ID,
        name: 'Agent 提醒',
        description: '审批请求与运行结束提醒',
        importance: 4,
        visibility: 1,
        vibration: true,
      })
      channelReady = true
    }
    if (!permissionChecked) {
      const current = await LocalNotifications.checkPermissions()
      if (current.display === 'prompt' || current.display === 'prompt-with-rationale') {
        await LocalNotifications.requestPermissions()
      }
      permissionChecked = true
    }
  } catch {
    // 渠道/权限不可用只是没有通知，不影响连接。
  }
}

export type LocalNoticeInput = {
  /** 稳定的去重键：同一 key 只保留一条，避免连点/重放刷屏。 */
  key: string
  title: string
  body: string
}

/** 发一条本地通知；后台才有意义，前台已有页内横幅，不再重复提醒。 */
export async function showLocalNotice(input: LocalNoticeInput): Promise<void> {
  if (!isNative() || !notificationsEnabled()) return
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') return
  try {
    await LocalNotifications.schedule({
      notifications: [
        {
          id: hashId(input.key),
          title: input.title,
          body: truncate(input.body),
          channelId: CHANNEL_ID,
          smallIcon: 'ic_stat_icon_config_sample',
          schedule: { at: new Date(Date.now() + 200) },
        },
      ],
    })
  } catch {
    // 发不出去就算了：通知是锦上添花，不能反噬主链路。
  }
}

function truncate(text: string): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > MAX_BODY ? `${single.slice(0, MAX_BODY - 1)}…` : single
}

/** 通知 id 必须是 32 位整数：用稳定字符串哈希，保证同一 key 覆盖而不是堆积。 */
function hashId(key: string): number {
  let hash = 0
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0
  }
  return Math.abs(hash) % 2_147_483_647
}
