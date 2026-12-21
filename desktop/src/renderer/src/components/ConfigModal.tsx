import {  useMemo, useState , type JSX } from 'react'
import type { AppBootstrap, ConfigView } from '../../../shared/ipc'
import { toErrorMessage } from '../utils'

interface ConfigModalProps {
  bootstrap: AppBootstrap
  onClose: () => void
  onImportLocal: () => Promise<AppBootstrap>
  onRefresh: () => Promise<AppBootstrap>
  onRefreshOne: (configId: string) => Promise<AppBootstrap>
  onSetEnabled: (configId: string, enabled: boolean) => Promise<AppBootstrap>
  onAddRemote: (url: string) => Promise<AppBootstrap>
  onRemove: (configId: string) => Promise<AppBootstrap>
}

function kindLabel(config: ConfigView): string {
  if (config.kind === 'preset') return '预置'
  if (config.kind === 'repository') return config.origin === 'local' ? '本地多仓' : '远程多仓'
  if (config.kind === 'local') return '本地'
  return '远程'
}

function kindClass(config: ConfigView): string {
  if (config.kind === 'preset') return 'badge ok'
  if (config.kind === 'local') return 'badge info'
  if (config.kind === 'repository') return 'badge warn'
  return 'badge ok'
}

function sourceLabel(config: ConfigView): string | undefined {
  if (config.url) return config.url
  if (config.fileName) return config.fileName
  return undefined
}

export function ConfigModal({
  bootstrap,
  onClose,
  onImportLocal,
  onRefresh,
  onRefreshOne,
  onSetEnabled,
  onAddRemote,
  onRemove
}: ConfigModalProps): JSX.Element {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)

  const run = async (label: string, action: () => Promise<AppBootstrap>, successMessage?: string): Promise<boolean> => {
    setBusy(label)
    setError(undefined)
    setMessage(undefined)
    try {
      await action()
      if (successMessage) setMessage(successMessage)
      return true
    } catch (err) {
      setError(toErrorMessage(err))
      return false
    } finally {
      setBusy(null)
    }
  }

  const childrenByParent = useMemo(() => {
    const map = new Map<string, ConfigView[]>()
    for (const config of bootstrap.configs) {
      if (!config.parentId) continue
      const list = map.get(config.parentId) ?? []
      list.push(config)
      map.set(config.parentId, list)
    }
    return map
  }, [bootstrap.configs])

  const topLevelConfigs = useMemo(
    () => bootstrap.configs.filter((config) => !config.parentId),
    [bootstrap.configs]
  )

  const descendantIds = (configId: string): ConfigView[] => {
    const result: ConfigView[] = []
    const visit = (id: string) => {
      for (const child of childrenByParent.get(id) ?? []) {
        result.push(child)
        visit(child.id)
      }
    }
    visit(configId)
    return result
  }

  const aggregateStats = (config: ConfigView) => {
    const all = [config, ...descendantIds(config.id)]
    const leafConfigs = all.filter((item) => item.kind !== 'repository')
    const siteCount = leafConfigs.reduce((sum, item) => sum + item.siteCount, 0)
    const supportedCount = leafConfigs.reduce((sum, item) => sum + item.supportedCount, 0)
    const unsupportedCount = leafConfigs.reduce((sum, item) => sum + item.unsupportedCount, 0)
    const failedCount = all.filter((item) => Boolean(item.lastError)).length
    const childCount = all.length - 1
    return { siteCount, supportedCount, unsupportedCount, failedCount, childCount }
  }

  const totalSupported = bootstrap.sites.filter(
    (site) => site.compatibility.kind !== 'unsupported'
  ).length

  const handleAdd = () => {
    const trimmed = url.trim()
    if (trimmed === '') {
      setError('请输入远程 TVBox 配置地址')
      return
    }
    void run('add', () => onAddRemote(trimmed), '远程配置已加载（支持多仓展开；失败子仓库会保留错误提示）').then((ok) => {
      if (ok) setUrl('')
    })
  }

  const handleImportLocal = () => {
    void run('import-local', onImportLocal, '本地配置已导入并保存（重启后自动加载，源文件不可读时保留缓存）')
  }

  const handleToggleEnabled = (config: ConfigView, enabled: boolean) => {
    setPendingDeleteId(null)
    void run(`enable-${config.id}`, () => onSetEnabled(config.id, enabled))
  }

  const handleDelete = (config: ConfigView) => {
    if (pendingDeleteId !== config.id) {
      setPendingDeleteId(config.id)
      setMessage(`再次点击“确认删除”将删除“${config.name}”${childrenByParent.has(config.id) ? '及其所有子仓库' : ''}。`)
      return
    }
    setPendingDeleteId(null)
    void run(`remove-${config.id}`, () => onRemove(config.id), `已删除配置：${config.name}`)
  }

  const renderChildRows = (parentId: string, depth: number): JSX.Element[] => {
    const children = childrenByParent.get(parentId) ?? []
    return children.flatMap((child) => {
      const stats = aggregateStats(child)
      const row = (
        <div
          className={`config-child${child.enabled ? '' : ' disabled'}`}
          key={child.id}
          style={{ marginLeft: Math.min(depth, 3) * 14 }}
          data-testid={`config-child-${child.id}`}
        >
          <div className="config-child-head">
            <label className="config-enable">
              <input
                type="checkbox"
                checked={child.enabled}
                disabled={busy !== null}
                onChange={(event) => handleToggleEnabled(child, event.target.checked)}
                data-testid={`config-enabled-${child.id}`}
              />
              <span className="config-child-name">{child.name}</span>
              <span className={kindClass(child)}>{kindLabel(child)}</span>
            </label>
            <div className="config-actions">
              <button
                type="button"
                className="btn small"
                disabled={busy !== null}
                onClick={() =>
                  void run(`refresh-${child.id}`, () => onRefreshOne(child.id), `已刷新：${child.name}（失败时保留缓存）`)
                }
                data-testid={`config-refresh-${child.id}`}
              >
                刷新
              </button>
            </div>
          </div>
          <div className="config-child-meta">
            站点 {stats.siteCount} 个 · 可用 {stats.supportedCount} · 不支持 {stats.unsupportedCount}
            {child.kind === 'repository' ? ` · 子仓库 ${stats.childCount}` : ''}
            {' · '}更新：{new Date(child.fetchedAt).toLocaleString()}
            {sourceLabel(child) ? (
              <>
                <br />
                来源：{sourceLabel(child)}
              </>
            ) : null}
          </div>
          {child.lastError && <div className="config-item-error">错误：{child.lastError}</div>}
          {child.warnings.length > 0 && (
            <div className="config-item-warning">提示：{child.warnings.slice(0, 2).join('；')}</div>
          )}
          {renderChildRows(child.id, depth + 1)}
        </div>
      )
      return [row]
    })
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()} data-testid="config-modal">
        <div className="modal-head">
          <h2>配置管理</h2>
          <button type="button" className="btn small ghost" onClick={onClose} data-testid="config-close">
            关闭
          </button>
        </div>

        <div className="section-meta" style={{ marginBottom: 12, lineHeight: 1.6 }}>
          预置真实源启动时自动加载；可添加远程 TVBox JSON / JSONC / base64 / FongMi 多仓，也可导入本地 JSON
          配置。配置、排序、隐藏、外观与主题设置会自动保存到本机状态文件，重启后继续生效。刷新失败时保留上次缓存并显示错误原因；不会读取或存储任何 Cookie / token。
        </div>

        {error && (
          <div className="banner error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}
        {message && (
          <div className="banner warn" style={{ marginBottom: 12 }}>
            {message}
          </div>
        )}
        {bootstrap.stateWarning && (
          <div className="banner warn" style={{ marginBottom: 12 }}>
            {bootstrap.stateWarning}
          </div>
        )}
        {bootstrap.configs.length > 0 && totalSupported === 0 && (
          <div className="banner warn" style={{ marginBottom: 12 }} data-testid="config-zero-compatible-warning">
            当前启用的配置共包含 0 个协议兼容站点。请刷新、启用其他配置，或查看下方各配置的不支持 / 加载错误原因。
          </div>
        )}

        {topLevelConfigs.length === 0 && (
          <div className="empty-state small" style={{ padding: '20px 10px' }}>
            暂无配置。可添加远程配置或导入本地 JSON。
          </div>
        )}

        {topLevelConfigs.map((config) => {
          const stats = aggregateStats(config)
          const hasChildren = childrenByParent.has(config.id)
          return (
            <div
              className={`config-item${config.enabled ? '' : ' disabled'}`}
              key={config.id}
              data-testid={`config-card-${config.id}`}
            >
              <div className="config-item-head">
                <label className="config-enable">
                  <input
                    type="checkbox"
                    checked={config.enabled}
                    disabled={busy !== null}
                    onChange={(event) => handleToggleEnabled(config, event.target.checked)}
                    data-testid={`config-enabled-${config.id}`}
                  />
                  <strong style={{ fontSize: 13 }}>{config.name}</strong>
                  <span className={kindClass(config)} style={{ verticalAlign: 1 }}>
                    {kindLabel(config)}
                  </span>
                </label>
                <div className="config-actions">
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`refresh-${config.id}`, () => onRefreshOne(config.id), `已刷新：${config.name}（失败时保留缓存）`)
                    }
                    data-testid={`config-refresh-${config.id}`}
                  >
                    刷新
                  </button>
                  {config.kind !== 'preset' && (
                    <button
                      type="button"
                      className={`btn small${pendingDeleteId === config.id ? ' danger' : ''}`}
                      disabled={busy !== null}
                      onClick={() => handleDelete(config)}
                      data-testid={`config-delete-${config.id}`}
                    >
                      {pendingDeleteId === config.id ? '确认删除' : '删除'}
                    </button>
                  )}
                </div>
              </div>
              <div className="config-item-meta">
                站点 {stats.siteCount} 个 · 可用 {stats.supportedCount} · 不支持 {stats.unsupportedCount}
                {hasChildren ? ` · 子仓库 ${stats.childCount}` : ''}
                {stats.failedCount > 0 ? ` · 失败项 ${stats.failedCount}` : ''}
                {!config.enabled ? ' · 已停用' : ''}
                <br />
                最近更新：{new Date(config.fetchedAt).toLocaleString()}
                {config.author ? ` · 作者：${config.author}` : ''}
                {sourceLabel(config) ? (
                  <>
                    <br />
                    来源：{sourceLabel(config)}
                  </>
                ) : null}
              </div>
              {config.lastError && (
                <div className="config-item-error" data-testid={`config-error-${config.id}`}>
                  刷新/加载错误：{config.lastError}
                </div>
              )}
              {config.warnings.length > 0 && (
                <div className="config-item-warning">提示：{config.warnings.slice(0, 3).join('；')}</div>
              )}
              {hasChildren && <div className="config-children">{renderChildRows(config.id, 0)}</div>}
            </div>
          )
        })}

        <div className="config-add-row">
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://example.com/tvbox.json（支持多仓 URL）"
            onKeyDown={(event) => {
              if (event.key === 'Enter') handleAdd()
            }}
            data-testid="config-url-input"
          />
          <button
            type="button"
            className="btn primary"
            disabled={busy !== null}
            onClick={handleAdd}
            data-testid="config-add-remote"
          >
            {busy === 'add' ? '加载中…' : '添加远程配置'}
          </button>
        </div>

        <div className="config-footer-actions">
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={handleImportLocal}
            data-testid="import-local-config"
          >
            {busy === 'import-local' ? '导入中…' : '导入本地 JSON'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() => void run('refresh', onRefresh, '已刷新全部配置（失败项保留缓存）')}
            data-testid="refresh-configs"
          >
            {busy === 'refresh' ? '刷新中…' : '刷新全部配置'}
          </button>
        </div>
      </div>
    </div>
  )
}
