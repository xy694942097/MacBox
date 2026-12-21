import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { AppBootstrap, ConfigView, SiteView } from '../../../shared/ipc'
import {
  SITE_ALIAS_MAX_LENGTH,
  type SourceLibraryPreferencesPatch
} from '../../../core/sourceLibrary'
import { toErrorMessage } from '../utils'
import { Icon } from './Icon'

interface ConfigModalProps {
  bootstrap: AppBootstrap
  onClose: () => void
  onImportLocal: () => Promise<AppBootstrap>
  onRefresh: () => Promise<AppBootstrap>
  onRefreshOne: (configId: string) => Promise<AppBootstrap>
  onSetEnabled: (configId: string, enabled: boolean) => Promise<AppBootstrap>
  onAddRemote: (url: string) => Promise<AppBootstrap>
  onRemove: (configId: string) => Promise<AppBootstrap>
  onUpdatePreferences: (patch: SourceLibraryPreferencesPatch) => Promise<unknown>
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

interface SiteAliasRowProps {
  site: SiteView
  alias: string
  disabled: boolean
  onCommit: (site: SiteView, alias: string) => Promise<boolean>
}

function SiteAliasRow({ site, alias, disabled, onCommit }: SiteAliasRowProps): JSX.Element {
  const [draft, setDraft] = useState(alias)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setDraft(alias)
  }, [alias])

  const commit = () => {
    const trimmed = draft.trim().slice(0, SITE_ALIAS_MAX_LENGTH)
    if (trimmed === alias.trim()) {
      setDraft(alias)
      return
    }
    setSaving(true)
    void onCommit(site, trimmed)
      .then((ok) => {
        if (!ok) setDraft(alias)
      })
      .finally(() => setSaving(false))
  }

  return (
    <div className="alias-row" data-testid={`alias-row-${site.key || site.id}`}>
      <div className="alias-original" title={`${site.name}\nkey：${site.key || '无'}\n${site.api || '无地址'}`}>
        <div className="alias-original-name">{site.name}</div>
        <div className="alias-original-meta">
          {site.key || '无 key'} · {site.api || '无地址'}
        </div>
      </div>
      <input
        className="alias-input"
        value={draft}
        maxLength={SITE_ALIAS_MAX_LENGTH}
        placeholder="默认使用原名"
        disabled={disabled || saving}
        aria-label={`站点别名：${site.name}`}
        title="留空则显示原名；原始 key 与地址不变"
        data-testid={`site-alias-input-${site.key || site.id}`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          } else if (event.key === 'Escape') {
            event.stopPropagation()
            setDraft(alias)
          }
        }}
      />
    </div>
  )
}

interface SiteAliasEditorProps {
  configId: string
  configName: string
  sites: SiteView[]
  aliases: Record<string, string>
  disabled: boolean
  onCommit: (site: SiteView, alias: string) => Promise<boolean>
}

function SiteAliasEditor({
  configId,
  configName,
  sites,
  aliases,
  disabled,
  onCommit
}: SiteAliasEditorProps): JSX.Element | null {
  const [open, setOpen] = useState(false)
  if (sites.length === 0) return null
  const aliasedCount = sites.filter((site) => (aliases[site.id] ?? '').trim() !== '').length
  return (
    <div className="alias-editor">
      <button
        type="button"
        className="alias-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title={`${configName} 的站点别名`}
        data-testid={`alias-toggle-${configId}`}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={12} />
        <span>站点别名</span>
        <span className="alias-count">
          {aliasedCount > 0 ? `${aliasedCount}/${sites.length}` : sites.length}
        </span>
      </button>
      {open && (
        <div className="alias-list" data-testid={`alias-list-${configId}`}>
          {sites.map((site) => (
            <SiteAliasRow
              key={site.id}
              site={site}
              alias={aliases[site.id] ?? ''}
              disabled={disabled}
              onCommit={onCommit}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function ConfigModal({
  bootstrap,
  onClose,
  onImportLocal,
  onRefresh,
  onRefreshOne,
  onSetEnabled,
  onAddRemote,
  onRemove,
  onUpdatePreferences
}: ConfigModalProps): JSX.Element {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [aliasSaving, setAliasSaving] = useState(false)
  const aliasesRef = useRef(bootstrap.preferences.siteAliases)

  useEffect(() => {
    aliasesRef.current = bootstrap.preferences.siteAliases
  }, [bootstrap.preferences.siteAliases])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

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

  const sitesByConfig = useMemo(() => {
    const map = new Map<string, SiteView[]>()
    for (const site of bootstrap.sites) {
      const list = map.get(site.configId) ?? []
      list.push(site)
      map.set(site.configId, list)
    }
    return map
  }, [bootstrap.sites])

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

  const commitAlias = async (site: SiteView, rawAlias: string): Promise<boolean> => {
    const trimmed = rawAlias.trim().slice(0, SITE_ALIAS_MAX_LENGTH)
    const next = { ...aliasesRef.current }
    if (trimmed === '' || trimmed === site.name) {
      delete next[site.id]
    } else {
      next[site.id] = trimmed
    }
    const previous = aliasesRef.current
    aliasesRef.current = next
    setError(undefined)
    setAliasSaving(true)
    try {
      await onUpdatePreferences({ siteAliases: next })
      setMessage(trimmed === '' || trimmed === site.name ? `已恢复原名：${site.name}` : `已更新别名：${trimmed}`)
      return true
    } catch (err) {
      aliasesRef.current = previous
      setError(toErrorMessage(err))
      return false
    } finally {
      setAliasSaving(false)
    }
  }

  const handleAdd = () => {
    const trimmed = url.trim()
    if (trimmed === '') {
      setError('请输入远程配置地址')
      return
    }
    void run('add', () => onAddRemote(trimmed), '远程配置已加载').then((ok) => {
      if (ok) setUrl('')
    })
  }

  const handleImportLocal = () => {
    void run('import-local', onImportLocal, '本地配置已导入')
  }

  const handleToggleEnabled = (config: ConfigView, enabled: boolean) => {
    setPendingDeleteId(null)
    void run(`enable-${config.id}`, () => onSetEnabled(config.id, enabled))
  }

  const handleDelete = (config: ConfigView) => {
    if (pendingDeleteId !== config.id) {
      setPendingDeleteId(config.id)
      setMessage(`再次点击“确认删除”将删除“${config.name}”${childrenByParent.has(config.id) ? '及其子仓库' : ''}。`)
      return
    }
    setPendingDeleteId(null)
    void run(`remove-${config.id}`, () => onRemove(config.id), `已删除：${config.name}`)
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
                  void run(`refresh-${child.id}`, () => onRefreshOne(child.id), `已刷新：${child.name}`)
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
                <span title={sourceLabel(child)}>来源：{sourceLabel(child)}</span>
              </>
            ) : null}
          </div>
          {child.lastError && <div className="config-item-error">错误：{child.lastError}</div>}
          {child.warnings.length > 0 && (
            <div className="config-item-warning">提示：{child.warnings.slice(0, 2).join('；')}</div>
          )}
          <SiteAliasEditor
            configId={child.id}
            configName={child.name}
            sites={sitesByConfig.get(child.id) ?? []}
            aliases={bootstrap.preferences.siteAliases}
            disabled={busy !== null || aliasSaving}
            onCommit={commitAlias}
          />
          {renderChildRows(child.id, depth + 1)}
        </div>
      )
      return [row]
    })
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="config-modal-title"
        onClick={(event) => event.stopPropagation()}
        data-testid="config-modal"
      >
        <div className="modal-head">
          <h2 id="config-modal-title">配置管理</h2>
          <button type="button" className="btn small ghost" onClick={onClose} data-testid="config-close">
            关闭
          </button>
        </div>

        <div className="modal-subtitle-row">
          <span className="modal-subtitle">更改自动保存；刷新失败保留缓存。</span>
          <details className="inline-help">
            <summary>
              <Icon name="help" size={12} />
              <span>说明</span>
            </summary>
            <div className="inline-help-body">
              预置真实源启动时自动加载；支持远程 TVBox JSON / JSONC / base64 / FongMi 多仓与本地 JSON。
              配置、排序、隐藏、别名、外观与主题保存在本机状态文件，不读取或存储 Cookie / token。
            </div>
          </details>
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
            当前配置中没有兼容站点，请查看下方原因或启用其他配置。
          </div>
        )}

        {topLevelConfigs.length === 0 && (
          <div className="empty-state small" style={{ padding: '20px 10px' }}>
            暂无配置。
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
                  <strong className="config-item-name">{config.name}</strong>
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
                      void run(`refresh-${config.id}`, () => onRefreshOne(config.id), `已刷新：${config.name}`)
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
                    <span title={sourceLabel(config)}>来源：{sourceLabel(config)}</span>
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
              <SiteAliasEditor
                configId={config.id}
                configName={config.name}
                sites={sitesByConfig.get(config.id) ?? []}
                aliases={bootstrap.preferences.siteAliases}
                disabled={busy !== null || aliasSaving}
                onCommit={commitAlias}
              />
              {hasChildren && <div className="config-children">{renderChildRows(config.id, 0)}</div>}
            </div>
          )
        })}

        <div className="config-add-row">
          <input
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="TVBox / 多仓配置地址"
            aria-label="远程配置地址"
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
            onClick={() => void run('refresh', onRefresh, '已刷新全部配置')}
            data-testid="refresh-configs"
          >
            {busy === 'refresh' ? '刷新中…' : '刷新全部配置'}
          </button>
        </div>
      </div>
    </div>
  )
}
