import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from '../components/ui/toast'
import { useI18n } from '../i18n'

/** 已经停在「局域网远程」设置页时，待配对卡片本身就在眼前，不再叠一层 toast。 */
const REMOTE_SETTINGS_PATH = '/settings/remote'

/** 六位验证码按 2-2-2 分组，与设置页待配对卡片保持一致。 */
function formatVerificationCode(code: string): string {
  if (code.length !== 6) return code
  return `${code.slice(0, 2)} ${code.slice(2, 4)} ${code.slice(4, 6)}`
}

/**
 * 手机扫码配对时的全局可见反馈。
 *
 * 主进程的 `pendingPairing` 只经设置页消费：用户停在别的页面时，手机扫了码、请求也到了，
 * 桌面却一条提示都没有（表现为「扫码了电脑没反应」）。这里订阅全局配对事件，
 * 收到请求就弹一条常驻 toast（设备名 + 验证码），点击直达设置页确认；
 * 批准/拒绝后收起，并在批准时补一条成功提示。
 */
export function RemotePairingToastListener() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const location = useLocation()
  const pathnameRef = useRef(location.pathname)
  pathnameRef.current = location.pathname
  const toastIdsRef = useRef(new Map<string, number>())
  const deviceNamesRef = useRef(new Map<string, string>())

  useEffect(() => {
    const dismissPairingToast = (requestId: string) => {
      const toastId = toastIdsRef.current.get(requestId)
      toastIdsRef.current.delete(requestId)
      if (toastId === undefined) return
      toast.dismiss(toastId)
    }

    const dispose = window.electronAPI.onRemoteGatewayEvent((event) => {
      if (event.kind === 'pairing-request') {
        const pending = event.pairing
        // 同一请求重复推送、或者用户已经在设置页看卡片时不弹。
        if (toastIdsRef.current.has(pending.requestId)) return
        if (pathnameRef.current === REMOTE_SETTINGS_PATH) return
        const toastId = toast.warning(t('remoteAccess.pairingToastTitle'), {
          description: t('remoteAccess.pairingToastDescription', {
            device: pending.deviceName,
            // 与设置页卡片同口径分组，方便和手机上的验证码逐段对照。
            code: formatVerificationCode(pending.verificationCode),
          }),
          durationMs: 0,
          actionLabel: t('remoteAccess.pairingToastAction'),
          actionVariant: 'primary',
          onAction: () => navigate(REMOTE_SETTINGS_PATH),
        })
        toastIdsRef.current.set(pending.requestId, toastId)
        deviceNamesRef.current.set(pending.requestId, pending.deviceName)
        return
      }
      if (event.kind !== 'pairing-resolved') return
      const deviceName = deviceNamesRef.current.get(event.requestId)
      deviceNamesRef.current.delete(event.requestId)
      dismissPairingToast(event.requestId)
      if (event.approved && deviceName) {
        toast.success(t('remoteAccess.pairingToastApproved', { device: deviceName }))
      }
    })

    return () => {
      dispose()
      for (const toastId of toastIdsRef.current.values()) toast.dismiss(toastId)
      toastIdsRef.current.clear()
      deviceNamesRef.current.clear()
    }
  }, [navigate, t])

  // 用户已经进到设置页：常驻 toast 收起，待配对卡片接住后续操作。
  useEffect(() => {
    if (location.pathname !== REMOTE_SETTINGS_PATH) return
    for (const requestId of [...toastIdsRef.current.keys()]) {
      const toastId = toastIdsRef.current.get(requestId)
      toastIdsRef.current.delete(requestId)
      deviceNamesRef.current.delete(requestId)
      if (toastId !== undefined) toast.dismiss(toastId)
    }
  }, [location.pathname])

  return null
}
