import {  useEffect, useRef, useState , type JSX } from 'react'
import type {
  CloudAuthStatusView,
  CloudProviderAuthView,
  CloudQrLoginStartView
} from '../../../shared/ipc'
import { toErrorMessage } from '../utils'
import {
  cloudAuthBadgeText,
  formatCountdown,
  formatSavedAt
} from '../../../shared/cloudLogin'
import { renderLoginQrDataUrl } from '../../../shared/qrCode'

type LoginPhase = 'idle' | 'starting' | 'waiting' | 'scanned' | 'authorized' | 'expired' | 'error'
type BusyAction = 'start' | 'cancel' | 'logout'

interface ActiveQrSession {
  expiresAt: number
}

interface CloudLoginModalProps {
  onClose: () => void
  onStatusChange?: (status: CloudAuthStatusView) => void
}

const api = window.macbox

const QUARK_POLL_INTERVAL_MS = 2_000

function isActivePhase(phase: LoginPhase): boolean {
  return phase === 'starting' || phase === 'waiting' || phase === 'scanned'
}

export function CloudLoginModal({
  onClose,
  onStatusChange
}: CloudLoginModalProps): JSX.Element {
  const [status, setStatus] = useState<CloudAuthStatusView | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [statusError, setStatusError] = useState<string | undefined>()
  const [phase, setPhase] = useState<LoginPhase>('idle')
  const [session, setSession] = useState<ActiveQrSession | null>(null)
  const [qrImageSrc, setQrImageSrc] = useState<string | null>(null)
  const [message, setMessage] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null)

  const operationRef = useRef(0)
  const mountedRef = useRef(true)
  const closeRef = useRef<() => void>(() => undefined)

  const applyStatus = (next: CloudAuthStatusView) => {
    if (!mountedRef.current) return
    setStatus(next)
    setStatusError(undefined)
    onStatusChange?.(next)
  }

  const refreshStatus = async (): Promise<CloudAuthStatusView | null> => {
    try {
      const next = await api.cloudAuthStatus()
      applyStatus(next)
      return next
    } catch (err) {
      if (mountedRef.current) setStatusError(toErrorMessage(err))
      return null
    } finally {
      if (mountedRef.current) setStatusLoading(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    void refreshStatus()
    return () => {
      mountedRef.current = false
      operationRef.current += 1
    }
    // Initial status load only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startLogin = async (): Promise<void> => {
    if (busyAction !== null) return
    const generation = ++operationRef.current
    setPhase('starting')
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    setError(undefined)
    setMessage(undefined)
    setStatusError(undefined)
    setBusyAction('start')
    try {
      const view: CloudQrLoginStartView = await api.cloudQuarkQrStart()
      if (generation !== operationRef.current) {
        if (!mountedRef.current) void api.cloudQuarkQrCancel().catch(() => undefined)
        return
      }
      if (!view.loginURL) throw new Error('夸克官方未返回登录二维码内容')
      const imageSrc = await renderLoginQrDataUrl(view.loginURL)
      if (generation !== operationRef.current) {
        if (!mountedRef.current) void api.cloudQuarkQrCancel().catch(() => undefined)
        return
      }
      const expiresInSeconds = Math.max(1, Math.floor(view.expiresInSeconds || 1))
      setQrImageSrc(imageSrc)
      setSession({ expiresAt: Date.now() + expiresInSeconds * 1000 })
      setRemainingSeconds(expiresInSeconds)
      setMessage(view.instructions)
      setPhase('waiting')
    } catch (err) {
      if (generation !== operationRef.current || !mountedRef.current) return
      setPhase('error')
      setError(toErrorMessage(err))
      setMessage(undefined)
      setQrImageSrc(null)
      setSession(null)
      setRemainingSeconds(0)
    } finally {
      if (generation === operationRef.current && mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  // Poll the active official QR login session until it resolves, expires or fails.
  useEffect(() => {
    if (!session || (phase !== 'waiting' && phase !== 'scanned')) return
    const generation = operationRef.current
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const result = await api.cloudQuarkQrPoll()
        if (cancelled || !mountedRef.current || generation !== operationRef.current) return
        if (result.state === 'waiting' || result.state === 'scanned') {
          setPhase(result.state)
          setMessage(result.message)
          timer = window.setTimeout(() => void tick(), QUARK_POLL_INTERVAL_MS)
          return
        }
        if (result.state === 'authorized') {
          setPhase('authorized')
          setMessage(result.message || '登录成功，会话已保存到系统安全存储')
          setSession(null)
          setQrImageSrc(null)
          setRemainingSeconds(0)
          try {
            const next = await api.cloudAuthStatus()
            if (!cancelled && mountedRef.current && generation === operationRef.current) {
              applyStatus(next)
            }
          } catch (err) {
            if (!cancelled && mountedRef.current) setStatusError(toErrorMessage(err))
          }
          return
        }
        setPhase('expired')
        setMessage(result.message || '二维码已过期，请刷新二维码后重试')
        setSession(null)
        setQrImageSrc(null)
        setRemainingSeconds(0)
      } catch (err) {
        if (cancelled || !mountedRef.current || generation !== operationRef.current) return
        setPhase('error')
        setError(toErrorMessage(err))
        setMessage(undefined)
        setSession(null)
        setQrImageSrc(null)
        setRemainingSeconds(0)
        void api.cloudQuarkQrCancel().catch(() => undefined)
      }
    }
    timer = window.setTimeout(() => void tick(), QUARK_POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [session, phase])

  // Local countdown; when it reaches zero, invalidate the session and clear main memory.
  useEffect(() => {
    if (!session) return
    const update = () => {
      const remaining = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000))
      setRemainingSeconds(remaining)
      if (remaining <= 0 && (phase === 'waiting' || phase === 'scanned')) {
        operationRef.current += 1
        setPhase('expired')
        setMessage('二维码已过期，请刷新二维码后重试')
        setError(undefined)
        setSession(null)
        setQrImageSrc(null)
        setRemainingSeconds(0)
        void api.cloudQuarkQrCancel().catch(() => undefined)
      }
    }
    update()
    const timer = window.setInterval(update, 1_000)
    return () => window.clearInterval(timer)
  }, [session, phase])

  const handleCancel = async (): Promise<void> => {
    if (busyAction !== null) return
    operationRef.current += 1
    setBusyAction('cancel')
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    setError(undefined)
    setPhase('idle')
    setMessage('已取消夸克扫码登录，未保存任何凭证')
    try {
      const next = await api.cloudQuarkQrCancel()
      applyStatus(next)
    } catch (err) {
      if (mountedRef.current) setStatusError(toErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleLogout = async (): Promise<void> => {
    if (busyAction !== null || isActivePhase(phase)) return
    operationRef.current += 1
    setBusyAction('logout')
    setError(undefined)
    setStatusError(undefined)
    setPhase('idle')
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    try {
      const next = await api.cloudQuarkLogout()
      applyStatus(next)
      if (mountedRef.current) {
        setMessage('已退出夸克登录，本机安全存储中的凭证已清除')
      }
    } catch (err) {
      if (mountedRef.current) setStatusError(toErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleClose = (): void => {
    const activeProvider = isActivePhase(phase)
    operationRef.current += 1
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    if (activeProvider) {
      void api.cloudQuarkQrCancel()
        .then((next) => onStatusChange?.(next))
        .catch(() => undefined)
    }
    onClose()
  }

  closeRef.current = handleClose

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const activeProvider = isActivePhase(phase)
  const busy = busyAction !== null

  const renderStatusMeta = (view: CloudProviderAuthView) => {
    if (!view.loggedIn) {
      if (view.message) return view.message
      return '未登录。官方扫码成功后，只会把会话保存到系统安全存储，不会显示 token/cookie。'
    }
    const saved = formatSavedAt(view.savedAt)
    const base = saved
      ? `已登录 · 会话保存于 ${saved}（系统安全存储）`
      : '已登录 · 会话保存在系统安全存储'
    return view.message ? `${base} · ${view.message}` : base
  }

  const renderLoginPanel = (): JSX.Element => {
    if (phase === 'starting') {
      return (
        <div className="cloud-qr-panel" data-testid="cloud-quark-qr-panel" data-state="starting">
          <span className="loading-inline">
            <span className="spinner" /> 正在获取夸克官方登录二维码…
          </span>
        </div>
      )
    }
    if ((phase === 'waiting' || phase === 'scanned') && qrImageSrc) {
      const scanned = phase === 'scanned'
      return (
        <div
          className="cloud-qr-panel"
          data-testid="cloud-quark-qr-panel"
          data-state={phase}
          data-provider="quark"
        >
          <div className="cloud-qr-frame">
            <img
              src={qrImageSrc}
              alt="夸克官方登录二维码"
              width={240}
              height={240}
              referrerPolicy="no-referrer"
              data-testid="cloud-qr-image"
            />
          </div>
          <div className="cloud-qr-status" data-testid="cloud-qr-status" data-state={phase}>
            <strong data-testid="cloud-qr-state-label">{scanned ? '已扫码，请在官方客户端确认' : '等待使用官方 App 扫码'}</strong>
            {message && <span data-testid="cloud-qr-instructions">{message}</span>}
          </div>
          <div className="cloud-qr-meta">
            <span data-testid="cloud-qr-countdown">
              二维码有效时间约 {formatCountdown(remainingSeconds)}
            </span>
            <span>二维码仅在本机临时展示，不会写入日志、状态文件或发送到其他服务。</span>
          </div>
          <div className="cloud-qr-actions">
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void startLogin()}
              data-testid="cloud-quark-refresh"
            >
              刷新二维码
            </button>
            <button
              type="button"
              className="btn small"
              disabled={busy}
              onClick={() => void handleCancel()}
              data-testid="cloud-quark-cancel"
            >
              取消扫码
            </button>
          </div>
        </div>
      )
    }
    if (phase === 'expired') {
      return (
        <div className="cloud-qr-panel" data-testid="cloud-quark-qr-panel" data-state="expired">
          <div className="cloud-qr-result" data-testid="cloud-qr-expired">
            <div className="banner warn">{message || '二维码已过期，请刷新二维码后重试'}</div>
            <div className="cloud-qr-actions">
              <button
                type="button"
                className="btn primary small"
                disabled={busy}
                onClick={() => void startLogin()}
                data-testid="cloud-quark-refresh"
              >
                刷新二维码
              </button>
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => void handleCancel()}
                data-testid="cloud-quark-cancel"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )
    }
    if (phase === 'error') {
      return (
        <div className="cloud-qr-panel" data-testid="cloud-quark-qr-panel" data-state="error">
          <div className="cloud-qr-result" data-testid="cloud-qr-error">
            <div className="banner error">{error || '生成官方登录二维码失败，请重试'}</div>
            <div className="cloud-qr-actions">
              <button
                type="button"
                className="btn primary small"
                disabled={busy}
                onClick={() => void startLogin()}
                data-testid="cloud-quark-retry"
              >
                重试
              </button>
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => void handleCancel()}
                data-testid="cloud-quark-cancel"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )
    }
    if (phase === 'authorized') {
      return (
        <div className="cloud-qr-panel" data-testid="cloud-quark-qr-panel" data-state="authorized">
          <div className="banner success" data-testid="cloud-qr-authorized">
            {message || '夸克登录成功，会话已保存到系统安全存储'}
          </div>
        </div>
      )
    }
    return <></>
  }

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div
        className="modal cloud-login-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cloud-login-title"
        onClick={(event) => event.stopPropagation()}
        data-testid="cloud-login-modal"
      >
        <div className="modal-head">
          <h2 id="cloud-login-title">夸克官方扫码登录</h2>
          <button
            type="button"
            className="btn small ghost"
            onClick={handleClose}
            data-testid="cloud-login-close"
          >
            关闭
          </button>
        </div>

        <div className="cloud-login-intro">
          仅使用夸克官方扫码登录渠道。登录凭证由主进程使用系统安全存储（Electron safeStorage）加密保存，
          界面、日志和状态文件都不会出现 token/cookie；二维码只在当前窗口临时展示，不写入磁盘。
        </div>

        {statusError && (
          <div className="banner error" data-testid="cloud-status-error">
            {statusError}
          </div>
        )}
        {phase === 'idle' && message && (
          <div className="banner" data-testid="cloud-login-message">
            {message}
          </div>
        )}

        {statusLoading && !status && (
          <div className="banner">
            <span className="loading-inline">
              <span className="spinner" /> 正在读取夸克登录状态…
            </span>
          </div>
        )}

        {status && (
          <section className="cloud-provider-card" data-testid="cloud-provider-quark">
            <div className="cloud-provider-head">
              <div className="cloud-provider-title">
                <span>{status.quark.displayName || '夸克网盘'}</span>
                <span className={`badge ${status.quark.loggedIn ? 'ok' : 'bad'}`} data-testid="cloud-quark-badge">
                  {cloudAuthBadgeText(status.quark)}
                </span>
              </div>
              {status.quark.loggedIn && (
                <button
                  type="button"
                  className="btn small"
                  disabled={busy || activeProvider}
                  onClick={() => void handleLogout()}
                  data-testid="cloud-quark-logout"
                >
                  {busyAction === 'logout' ? '正在退出…' : '退出登录'}
                </button>
              )}
            </div>
            <div className="cloud-provider-meta" data-testid="cloud-quark-meta">
              {renderStatusMeta(status.quark)}
            </div>
            {phase !== 'idle' ? (
              renderLoginPanel()
            ) : (
              <div className="cloud-provider-actions">
                <button
                  type="button"
                  className="btn primary small"
                  disabled={busy || activeProvider}
                  onClick={() => void startLogin()}
                  data-testid="cloud-quark-start"
                >
                  {status.quark.loggedIn ? '重新扫码登录' : '生成官方登录二维码'}
                </button>
              </div>
            )}
          </section>
        )}

        <div className="cloud-login-boundary">
          当前不会转存或保存公开分享文件到网盘，也不会写入、上传或删除任何云盘文件；
          公开分享的试看/时长限制不会因登录而绕过。
        </div>
      </div>
    </div>
  )
}
