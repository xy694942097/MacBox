import {  useEffect, useState , type JSX } from 'react'
import type { CMSVideoDetail, CMSVideoSummary } from '../../../core/cmsModels'
import { classifyMediaURL, mediaFormatBadge, resolveMediaURL } from '../../../core/media'
import { WoggEpisodeURL } from '../../../core/wogg'
import type { SiteView } from '../../../shared/ipc'

function isWoggEpisode(rawURL: string): boolean {
  return WoggEpisodeURL.parse(rawURL) !== undefined
}

function episodeIsPlayable(rawURL: string): boolean {
  return isWoggEpisode(rawURL) || resolveMediaURL(rawURL).ok
}

function episodePresentation(rawURL: string): { playable: boolean; badge: string; tooltip: string } {
  if (isWoggEpisode(rawURL)) {
    return {
      playable: true,
      badge: '云盘',
      tooltip: '云盘公开分享选集，播放时解析临时播放地址'
    }
  }
  const resolved = resolveMediaURL(rawURL)
  if (resolved.ok) {
    return { playable: true, badge: mediaFormatBadge(resolved.format), tooltip: rawURL }
  }
  const format = classifyMediaURL(rawURL)
  return {
    playable: false,
    badge: mediaFormatBadge(format),
    tooltip: format.kind === 'unsupported' ? format.reason : '当前格式不可播放'
  }
}

interface DetailViewProps {
  site: SiteView
  summary: CMSVideoSummary
  detail: CMSVideoDetail | null
  loading: boolean
  error?: string
  onBack: () => void
  onPlayEpisode: (sourceIndex: number, episodeIndex: number) => void
}

function pickDefaultSource(detail: CMSVideoDetail): number {
  const withPlayable = detail.playSources.findIndex((source) =>
    source.episodes.some((episode) => episodeIsPlayable(episode.rawURL))
  )
  return withPlayable >= 0 ? withPlayable : 0
}

export function DetailView({
  site,
  summary,
  detail,
  loading,
  error,
  onBack,
  onPlayEpisode
}: DetailViewProps): JSX.Element {
  const [sourceIndex, setSourceIndex] = useState(0)
  const [posterFailed, setPosterFailed] = useState(false)

  useEffect(() => {
    setSourceIndex(detail ? pickDefaultSource(detail) : 0)
    setPosterFailed(false)
  }, [detail])

  const info = detail?.summary ?? summary
  const source = detail?.playSources[sourceIndex]
  const unsupportedEpisodes = source
    ? source.episodes.filter((episode) => !episodeIsPlayable(episode.rawURL))
    : []

  return (
    <div data-testid="detail-view">
      <div style={{ marginBottom: 14 }}>
        <button type="button" className="btn small ghost" onClick={onBack} data-testid="detail-back">
          ← 返回列表
        </button>
      </div>

      {loading && (
        <div className="banner">
          <span className="loading-inline">
            <span className="spinner" /> 正在加载详情…
          </span>
        </div>
      )}
      {error && (
        <div className="banner error" data-testid="detail-error">
          {error}
        </div>
      )}

      <div className="detail-layout">
        <div>
          {info.posterURL && !posterFailed ? (
            <img
              className="detail-poster"
              src={info.posterURL}
              alt={info.name}
              referrerPolicy="no-referrer"
              onError={() => setPosterFailed(true)}
            />
          ) : (
            <div className="detail-poster-fallback">{info.name.slice(0, 1)}</div>
          )}
          <div className="detail-meta" style={{ marginTop: 10 }}>
            <span>{site.name}</span>
          </div>
        </div>

        <div>
          <h1 className="detail-title">{info.name}</h1>
          <div className="detail-meta">
            {info.typeName && <span>{info.typeName}</span>}
            {info.year && <span>{info.year}</span>}
            {info.remarks && <span>{info.remarks}</span>}
            {detail?.area && <span>{detail.area}</span>}
            {detail?.score && <span>评分 {detail.score}</span>}
            {detail?.updatedAt && <span>更新 {detail.updatedAt}</span>}
          </div>

          {(detail?.director || detail?.actors) && (
            <div className="detail-meta">
              {detail.director && <span>导演：{detail.director}</span>}
              {detail.actors && <span>主演：{detail.actors}</span>}
            </div>
          )}

          {detail?.content && <p className="detail-content">{detail.content}</p>}

          {(site.compatibility.kind === 'woggCloud' ||
            detail?.playSources.some((item) =>
              item.episodes.some((episode) => isWoggEpisode(episode.rawURL))
            )) && (
            <div className="banner warn" data-testid="cloud-preview-note" style={{ marginBottom: 14 }}>
              云盘线路仅解析官方公开分享：不登录、不转存、不写入或删除网盘文件。公开预览可能有时长限制
              （夸克/阿里云盘/UC 均以实际返回为准）；播放器当前仅支持网盘转码返回的 MP4/M3U8，
              MKV/ASS 等格式不支持。
            </div>
          )}

          {detail && detail.playSources.length === 0 && (
            <div className="banner warn">接口没有返回可识别的播放线路。</div>
          )}

          {detail && detail.playSources.length > 0 && (
            <>
              <div className="detail-block">
                <h3>播放线路</h3>
                <div className="source-tabs" data-testid="source-tabs">
                  {detail.playSources.map((item, index) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`source-tab${index === sourceIndex ? ' active' : ''}`}
                      onClick={() => setSourceIndex(index)}
                      data-testid="source-tab"
                    >
                      {item.name}（{item.episodes.length}）
                    </button>
                  ))}
                </div>
              </div>

              <div className="detail-block">
                <h3>选集</h3>
                {source && (
                  <div className="episode-grid" data-testid="episode-grid">
                    {source.episodes.map((episode, episodeIndex) => {
                      const present = episodePresentation(episode.rawURL)
                      return (
                        <button
                          key={episode.id}
                          type="button"
                          className="episode-button"
                          disabled={!present.playable}
                          title={present.tooltip}
                          onClick={() => onPlayEpisode(sourceIndex, episodeIndex)}
                          data-testid="episode-button"
                          data-playable={present.playable ? 'true' : 'false'}
                        >
                          <span className="episode-title">{episode.title}</span>
                          <span className={`episode-format${present.playable ? '' : ' bad'}`}>
                            {present.badge}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {unsupportedEpisodes.length > 0 && (
                  <div className="banner warn" style={{ marginTop: 10, marginBottom: 0 }} data-testid="unsupported-episodes">
                    该线路中有 {unsupportedEpisodes.length} 个条目不是直链 MP4/M3U8，已标记为不支持并禁用：
                    {unsupportedEpisodes
                      .slice(0, 3)
                      .map((episode) => `「${episode.title}」${classifyMediaURL(episode.rawURL).kind === 'unsupported' ? (classifyMediaURL(episode.rawURL) as { reason: string }).reason : ''}`)
                      .join('；')}
                  </div>
                )}
              </div>
            </>
          )}

          {!detail && !loading && !error && (
            <div className="banner">暂无详情数据。</div>
          )}
        </div>
      </div>
    </div>
  )
}
