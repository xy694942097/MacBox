import { useEffect, useRef, useState, type JSX } from 'react'
import type {
  CloudAuthStatusView,
  CloudLoginProvider,
  CloudProviderAuthView,
  CloudQrLoginStartView
} from '../../../shared/ipc'
import { cloudAuthBadgeText, formatCountdown, formatSavedAt } from '../../../shared/cloudLogin'
import { renderLoginQrDataUrl } from '../../../shared/qrCode'
import { toErrorMessage } from '../utils'

type LoginPhase = 'idle' | 'starting' | 'waiting' | 'scanned' | 'authorized' | 'expired' | 'error'
type BusyAction = 'start' | 'cancel' | 'logout'

interface ActiveQrSession {
  provider: CloudLoginProvider
  expiresAt: number
}

interface CloudLoginPanelProps {
  onStatusChange?: (status: CloudAuthStatusView) => void
}

const api = window.macbox
const POLL_INTERVAL_MS = 2_000
const PROVIDER_NAMES: Record<CloudLoginProvider, string> = { quark: '夸克网盘', aliyun: '阿里云盘' }

function isActivePhase(phase: LoginPhase): boolean {
  return phase === 'starting' || phase === 'waiting' || phase === 'scanned'
}

function startApi(provider: CloudLoginProvider): Promise<CloudQrLoginStartView> {
  return provider === 'quark' ? api.cloudQuarkQrStart() : api.cloudAliyunQrStart()
}

function pollApi(provider: CloudLoginProvider) {
  return provider === 'quark' ? api.cloudQuarkQrPoll() : api.cloudAliyunQrPoll()
}

function cancelApi(provider: CloudLoginProvider): Promise<CloudAuthStatusView> {
  return provider === 'quark' ? api.cloudQuarkQrCancel() : api.cloudAliyunQrCancel()
}

function logoutApi(provider: CloudLoginProvider): Promise<CloudAuthStatusView> {
  return provider === 'quark' ? api.cloudQuarkLogout() : api.cloudAliyunLogout()
}

export function CloudLoginPanel({ onStatusChange }: CloudLoginPanelProps): JSX.Element {
  const [status, setStatus] = useState<CloudAuthStatusView | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [statusError, setStatusError] = useState<string | undefined>()
  const [selectedProvider, setSelectedProvider] = useState<CloudLoginProvider>('quark')
  const [phase, setPhase] = useState<LoginPhase>('idle')
  const [session, setSession] = useState<ActiveQrSession | null>(null)
  const [qrImageSrc, setQrImageSrc] = useState<string | null>(null)
  const [message, setMessage] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null)

  const operationRef = useRef(0)
  const mountedRef = useRef(true)
  const activeProviderRef = useRef<CloudLoginProvider | undefined>(undefined)
  const statusChangeRef = useRef(onStatusChange)
  statusChangeRef.current = onStatusChange
  activeProviderRef.current = isActivePhase(phase)
    ? session?.provider ?? selectedProvider
    : undefined

  const applyStatus = (next: CloudAuthStatusView) => {
    if (!mountedRef.current) return
    setStatus(next)
    setStatusError(undefined)
    onStatusChange?.(next)
  }

  const refreshStatus = async (): Promise<void> => {
    try {
      applyStatus(await api.cloudAuthStatus())
    } catch (err) {
      if (mountedRef.current) setStatusError(toErrorMessage(err))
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
      const provider = activeProviderRef.current
      // Closing the settings center or changing category must cancel the active
      // provider session without exposing its credentials to the renderer.
      if (provider) {
        void cancelApi(provider)
          .then((next) => statusChangeRef.current?.(next))
          .catch(() => undefined)
      }
    }
    // Initial status load only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const startLogin = async (provider: CloudLoginProvider): Promise<void> => {
    if (busyAction !== null) return
    const generation = ++operationRef.current
    setSelectedProvider(provider)
    setPhase('starting')
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    setError(undefined)
    setMessage(undefined)
    setStatusError(undefined)
    setBusyAction('start')
    try {
      const view = await startApi(provider)
      if (generation !== operationRef.current) {
        if (!mountedRef.current) void cancelApi(provider).catch(() => undefined)
        return
      }
      if (!view.loginURL) throw new Error(`${PROVIDER_NAMES[provider]}官方未返回登录二维码内容`)
      const imageSrc = await renderLoginQrDataUrl(view.loginURL)
      if (generation !== operationRef.current) {
        if (!mountedRef.current) void cancelApi(provider).catch(() => undefined)
        return
      }
      const expiresInSeconds = Math.max(1, Math.floor(view.expiresInSeconds || 1))
      setQrImageSrc(imageSrc)
      setSession({ provider, expiresAt: Date.now() + expiresInSeconds * 1000 })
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
      if (generation === operationRef.current && mountedRef.current) setBusyAction(null)
    }
  }

  useEffect(() => {
    if (!session || (phase !== 'waiting' && phase !== 'scanned')) return
    const provider = session.provider
    const generation = operationRef.current
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      try {
        const result = await pollApi(provider)
        if (cancelled || !mountedRef.current || generation !== operationRef.current) return
        if (result.state === 'waiting' || result.state === 'scanned') {
          setPhase(result.state)
          setMessage(result.message)
          timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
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
            if (mountedRef.current && generation === operationRef.current) applyStatus(next)
          } catch (err) {
            if (mountedRef.current && generation === operationRef.current) setStatusError(toErrorMessage(err))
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
        void cancelApi(provider).catch(() => undefined)
      }
    }
    timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [session, phase])

  useEffect(() => {
    if (!session) return
    const provider = session.provider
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
        void cancelApi(provider).catch(() => undefined)
      }
    }
    update()
    const timer = window.setInterval(update, 1_000)
    return () => window.clearInterval(timer)
  }, [session, phase])

  const handleCancel = async (): Promise<void> => {
    if (busyAction !== null) return
    const provider = selectedProvider
    operationRef.current += 1
    setBusyAction('cancel')
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    setError(undefined)
    setPhase('idle')
    setMessage(`已取消${PROVIDER_NAMES[provider]}扫码登录，未保存任何凭证`)
    try {
      applyStatus(await cancelApi(provider))
    } catch (err) {
      if (mountedRef.current) setStatusError(toErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleLogout = async (provider: CloudLoginProvider): Promise<void> => {
    if (busyAction !== null || isActivePhase(phase)) return
    operationRef.current += 1
    setSelectedProvider(provider)
    setBusyAction('logout')
    setError(undefined)
    setStatusError(undefined)
    setPhase('idle')
    setSession(null)
    setQrImageSrc(null)
    setRemainingSeconds(0)
    try {
      applyStatus(await logoutApi(provider))
      if (mountedRef.current) setMessage(`已退出${PROVIDER_NAMES[provider]}登录，本机安全存储中的凭证已清除`)
    } catch (err) {
      if (mountedRef.current) setStatusError(toErrorMessage(err))
    } finally {
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const busy = busyAction !== null
  const active = isActivePhase(phase)
  const provider = selectedProvider
  const providerName = PROVIDER_NAMES[provider]

  const renderStatusMeta = (view: CloudProviderAuthView): string => {
    if (!view.loggedIn) {
      if (view.message) return view.message
      return '未登录。官方扫码成功后，只会把会话保存到系统安全存储，不会显示 token/cookie。'
    }
    const saved = formatSavedAt(view.savedAt)
    const base = saved ? `已登录 · 会话保存于 ${saved}（系统安全存储）` : '已登录 · 会话保存在系统安全存储'
    return view.message ? `${base} · ${view.message}` : base
  }

  const renderLoginPanel = (): JSX.Element => {
    const testID = `cloud-${provider}-qr-panel`
    if (phase === 'starting') {
      return <div className="cloud-qr-panel" data-testid={testID} data-state="starting"><span className="loading-inline"><span className="spinner" /> 正在获取{providerName}官方登录二维码…</span></div>
    }
    if ((phase === 'waiting' || phase === 'scanned') && qrImageSrc) {
      const scanned = phase === 'scanned'
      return (
        <div className="cloud-qr-panel" data-testid={testID} data-state={phase} data-provider={provider}>
          <div className="cloud-qr-frame"><img src={qrImageSrc} alt={`${providerName}官方登录二维码`} width={240} height={240} referrerPolicy="no-referrer" data-testid="cloud-qr-image" /></div>
          <div className="cloud-qr-status" data-testid="cloud-qr-status" data-state={phase}>
            <strong data-testid="cloud-qr-state-label">{scanned ? '已扫码，请在官方客户端确认' : '等待使用官方 App 扫码'}</strong>
            {message && <span data-testid="cloud-qr-instructions">{message}</span>}
          </div>
          <div className="cloud-qr-meta">
            <span data-testid="cloud-qr-countdown">二维码有效时间约 {formatCountdown(remainingSeconds)}</span>
            <span>二维码仅在本机临时展示，不会写入日志、状态文件或发送到其他服务。</span>
          </div>
          <div className="cloud-qr-actions">
            <button type="button" className="btn small" disabled={busy} onClick={() => void startLogin(provider)} data-testid={`cloud-${provider}-refresh`}>刷新二维码</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => void handleCancel()} data-testid={`cloud-${provider}-cancel`}>取消扫码</button>
          </div>
        </div>
      )
    }
    if (phase === 'expired' || phase === 'error') {
      return (
        <div className="cloud-qr-panel" data-testid={testID} data-state={phase}>
          <div className="cloud-qr-result" data-testid={phase === 'expired' ? 'cloud-qr-expired' : 'cloud-qr-error'}>
            <div className={`banner ${phase === 'expired' ? 'warn' : 'error'}`}>{phase === 'expired' ? message || '二维码已过期，请刷新二维码后重试' : error || '生成官方登录二维码失败，请重试'}</div>
            <div className="cloud-qr-actions">
              <button type="button" className="btn primary small" disabled={busy} onClick={() => void startLogin(provider)} data-testid={phase === 'expired' ? `cloud-${provider}-refresh` : `cloud-${provider}-retry`}>{phase === 'expired' ? '刷新二维码' : '重试'}</button>
              <button type="button" className="btn small" disabled={busy} onClick={() => void handleCancel()} data-testid={`cloud-${provider}-cancel`}>取消</button>
            </div>
          </div>
        </div>
      )
    }
    if (phase === 'authorized') {
      return <div className="cloud-qr-panel" data-testid={testID} data-state="authorized"><div className="banner success" data-testid="cloud-qr-authorized">{message || `${providerName}登录成功，会话已保存到系统安全存储`}</div></div>
    }
    return <></>
  }

  const renderProviderCard = (view: CloudProviderAuthView): JSX.Element => {
    const selected = selectedProvider === view.provider
    return (
      <section className="cloud-provider-card" data-testid={`cloud-provider-${view.provider}`} key={view.provider}>
        <div className="cloud-provider-head">
          <div className="cloud-provider-title">
            <span>{view.displayName || PROVIDER_NAMES[view.provider]}</span>
            <span className={`badge ${view.loggedIn ? 'ok' : 'bad'}`} data-testid={`cloud-${view.provider}-badge`}>{cloudAuthBadgeText(view)}</span>
          </div>
          {view.loggedIn && <button type="button" className="btn small" disabled={busy || active} onClick={() => void handleLogout(view.provider)} data-testid={`cloud-${view.provider}-logout`}>{busyAction === 'logout' && selected ? '正在退出…' : '退出登录'}</button>}
        </div>
        <div className="cloud-provider-meta" data-testid={`cloud-${view.provider}-meta`}>{renderStatusMeta(view)}</div>
        {selected && phase !== 'idle' ? renderLoginPanel() : (
          <div className="cloud-provider-actions">
            <button type="button" className="btn small" disabled={busy || active} onClick={() => void startLogin(view.provider)} data-testid={`cloud-${view.provider}-start`}>{view.loggedIn ? `重新登录${PROVIDER_NAMES[view.provider]}` : `登录${PROVIDER_NAMES[view.provider]}`}</button>
          </div>
        )}
      </section>
    )
  }

  return (
    <div className="cloud-login-panel" data-testid="cloud-login-panel">
      <div className="cloud-login-intro">仅使用夸克与阿里云盘官方消费者网页登录渠道。登录凭证由主进程使用系统安全存储（Electron safeStorage）加密保存，界面、日志和状态文件都不会出现 token/cookie；二维码只在当前窗口临时展示，不写入磁盘。</div>
      {statusError && <div className="banner error" data-testid="cloud-status-error">{statusError}</div>}
      {phase === 'idle' && message && <div className="banner" data-testid="cloud-login-message">{message}</div>}
      {statusLoading && !status && <div className="banner"><span className="loading-inline"><span className="spinner" /> 正在读取云盘登录状态…</span></div>}
      {status && <>{renderProviderCard(status.quark)}{renderProviderCard(status.aliyun)}</>}
      <div className="cloud-login-boundary">公开分享默认只读。阿里云盘已登录且当前选集的官方分享原画明确不可用时，播放会自动在本人根目录只为当前选集创建 1 个临时副本，不再额外弹窗确认。夸克完整播放会临时转存当前选集。播放结束或切换时仅清理本轮新副本（夸克含其匹配回收站记录）；不支持任意文件写入、批量删除或清空回收站。</div>
    </div>
  )
}
