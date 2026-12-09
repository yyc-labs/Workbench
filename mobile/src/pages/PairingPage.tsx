import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { CheckIcon, CloseIcon, LockIcon } from '../components/icons'
import { describeConnectionError } from '../lib/connectionError'
import { useAppStore } from '../state/appStore'

export function PairingPage() {
  const navigate = useNavigate()
  const status = useAppStore((state) => state.status)
  const pairing = useAppStore((state) => state.pairing)
  const actions = useAppStore((state) => state.actions)

  useEffect(() => {
    if (status.status === 'ready') {
      const timer = window.setTimeout(() => navigate('/sessions', { replace: true }), 400)
      return () => window.clearTimeout(timer)
    }
  }, [navigate, status.status])

  const code = pairing?.code ?? ''
  const errorView = status.status === 'error' ? describeConnectionError(status.errorCode, status.message) : null

  return (
    <div className="screen">
      <div className="topbar">
        <button
          type="button"
          className="icon-btn"
          aria-label="取消"
          onClick={() => {
            actions.disconnect()
            navigate('/connect', { replace: true })
          }}
        >
          <CloseIcon size={18} />
        </button>
        <span className="conn-pill">
          <span className={`dot ${status.status === 'error' ? 'dot-off' : 'dot-run'}`} />
          {status.status === 'error' ? '连接失败' : status.status === 'authenticating' ? '等待电脑批准' : '加密连接'}
        </span>
      </div>

      <div className="verify">
        <div className="ring">
          <LockIcon size={34} />
        </div>
        <h2>核对验证码</h2>
        <p className="screen-sub">
          电脑上会显示同一组验证码。
          <br />
          核对一致后，请在电脑上批准本次配对。
        </p>

        <div className="code-card">
          {code ? (
            <>
              <span>{code.slice(0, 2)}</span>
              <span>{code.slice(2, 4)}</span>
              <span>{code.slice(4, 6)}</span>
            </>
          ) : (
            <>
              <span className="waiting">
                <span>···</span>
              </span>
              <span className="waiting">
                <span>···</span>
              </span>
              <span className="waiting">
                <span>···</span>
              </span>
            </>
          )}
        </div>

        <div className="card steps">
          <div className="step">
            <span className="step-ic">
              <CheckIcon size={12} />
            </span>
            <div>
              <b>服务器指纹已固定</b>
              <span>SPKI · SHA-256，与二维码一致</span>
            </div>
          </div>
          <div className="step">
            <span className="step-ic">
              <CheckIcon size={12} />
            </span>
            <div>
              <b>设备密钥签名完成</b>
              <span>P-256 · 私钥驻系统安全区</span>
            </div>
          </div>
          <div className="step">
            <span className="step-dot">
              <span className={`dot ${status.status === 'error' ? 'dot-off' : 'dot-warn pulse'}`} />
            </span>
            <div>
              <b>{status.status === 'error' ? (errorView?.title ?? '配对未完成') : '等待电脑批准'}</b>
              <span>{status.status === 'error' ? (errorView?.hint ?? '请重新扫码') : '此请求 120 秒内有效，过期作废'}</span>
            </div>
          </div>
        </div>

        {status.status === 'error' ? (
          <button type="button" className="btn btn-quiet" onClick={() => navigate('/connect', { replace: true })}>
            返回重新扫码
          </button>
        ) : (
          <p className="tiny-note" style={{ textAlign: 'center' }}>
            不是你发起的请求？立即断开并检查电脑。
          </p>
        )}

        <button
          type="button"
          className="btn btn-ghost"
          style={{ color: 'var(--danger)' }}
          onClick={() => {
            actions.disconnect()
            navigate('/connect', { replace: true })
          }}
        >
          断开连接
        </button>
      </div>
    </div>
  )
}
