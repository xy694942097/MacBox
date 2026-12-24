import { useEffect, useState, type JSX } from 'react'
import type { CMSVideoDetail, CMSVideoSummary } from '../../../core/cmsModels'
import type { PlaybackHistoryEntry } from '../../../core/playbackHistory'
import { describePlaybackResource } from '../../../core/playbackResource'
import { WoggEpisodeURL } from '../../../core/wogg'
import type { SiteView } from '../../../shared/ipc'
import { CachedPoster } from './CachedPoster'
import { displayRemarks } from '../../../shared/videoMeta'
import { EpisodeGrid, type EpisodePresentation } from './EpisodeGrid'
import { Icon } from './Icon'

type SourceKind = SiteView['compatibility']['kind']

function isWoggEpisode(rawURL: string): boolean {
  return WoggEpisodeURL.parse(rawURL) !== undefined
}

function episodeIsPlayable(rawURL: string, sourceKind: SourceKind): boolean {
  return describePlaybackResource(rawURL, sourceKind).resolution !== 'unsupported'
}

function episodePresentation(rawURL: string, sourceKind: SourceKind): EpisodePresentation {
  const resource = describePlaybackResource(rawURL, sourceKind)
  if (resource.resolution === 'deferred') {
    if (resource.kind === 'jsSpider' || resource.kind === 'androidSpider' || resource.kind === 'pythonSpider') {
      return { playable: true, tooltip: '播放时由已启用的 Spider 解析公开播放地址' }
    }
    if (resource.kind === 'huyaLive') {
      return { playable: true, tooltip: '播放时获取虎牙公开直播地址' }
    }
    return {
      playable: true,
      tooltip: '云盘公开分享选集，播放时解析临时播放地址'
    }
  }
  if (resource.resolution === 'ready') {
    return { playable: true, tooltip: rawURL }
  }
  return { playable: false, tooltip: resource.reason }
}

interface DetailViewProps {
  site: SiteView
  summary: CMSVideoSummary
  detail: CMSVideoDetail | null
  currentEpisode?: { sourceIndex: number; episodeIndex: number } | null
  loading: boolean
  error?: string
  /** Used to offer “继续播放” when this title was watched here before. */
  playbackHistory: PlaybackHistoryEntry[]
  onBack: () => void
  onPlayEpisode: (sourceIndex: number, episodeIndex: number) => void
}

interface PlayTarget {
  sourceIndex: number
  episodeIndex: number
  /** Set when the target comes from a saved position rather than the first episode. */
  resume?: PlaybackHistoryEntry
}

/**
 * What the main play button starts: the saved episode when there is a usable one for this title
 * on this source, otherwise the first playable episode of the selected line.
 */
function pickPlayTarget(
  detail: CMSVideoDetail,
  siteId: string,
  sourceKind: SourceKind,
  sourceIndex: number,
  playbackHistory: PlaybackHistoryEntry[]
): PlayTarget | undefined {
  const saved = playbackHistory.find((entry) => entry.siteId === siteId && entry.videoId === detail.summary.id)
  if (saved && !saved.completed) {
    const savedEpisode = detail.playSources[saved.sourceIndex]?.episodes[saved.episodeIndex]
    if (savedEpisode && episodeIsPlayable(savedEpisode.rawURL, sourceKind)) {
      return { sourceIndex: saved.sourceIndex, episodeIndex: saved.episodeIndex, resume: saved }
    }
  }
  const episodes = detail.playSources[sourceIndex]?.episodes ?? []
  const firstPlayable = episodes.findIndex((episode) => episodeIsPlayable(episode.rawURL, sourceKind))
  return firstPlayable >= 0 ? { sourceIndex, episodeIndex: firstPlayable } : undefined
}

function pickDefaultSource(detail: CMSVideoDetail, sourceKind: SourceKind): number {
  const withPlayable = detail.playSources.findIndex((source) =>
    source.episodes.some((episode) => episodeIsPlayable(episode.rawURL, sourceKind))
  )
  return withPlayable >= 0 ? withPlayable : 0
}

export function DetailView({
  site,
  summary,
  detail,
  currentEpisode,
  loading,
  error,
  playbackHistory,
  onBack,
  onPlayEpisode
}: DetailViewProps): JSX.Element {
  const [sourceIndex, setSourceIndex] = useState(currentEpisode?.sourceIndex ?? 0)
  const sourceKind = site.compatibility.kind

  useEffect(() => {
    const currentSource =
      currentEpisode && detail?.playSources[currentEpisode.sourceIndex] ? currentEpisode.sourceIndex : undefined
    setSourceIndex(currentSource ?? (detail ? pickDefaultSource(detail, sourceKind) : 0))
  }, [detail, currentEpisode, sourceKind])

  const info = detail?.summary ?? summary
  const source = detail?.playSources[sourceIndex]
  const selectedEpisodeIndex =
    currentEpisode?.sourceIndex === sourceIndex ? currentEpisode.episodeIndex : undefined
  const playTarget = detail ? pickPlayTarget(detail, site.id, sourceKind, sourceIndex, playbackHistory) : undefined
  const unsupportedEpisodes = source
    ? source.episodes.filter((episode) => !episodeIsPlayable(episode.rawURL, sourceKind))
    : []

  return (
    <div className="detail-view" data-testid="detail-view">
      <div className="view-back-row">
        <button type="button" className="btn small ghost back-button" onClick={onBack} data-testid="detail-back">
          <Icon name="chevron-left" size={14} />
          返回列表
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
        <div className="detail-poster-column">
          {info.posterURL ? (
            <CachedPoster
              direct={site.compatibility.kind === 'huyaLive'}
              siteId={site.id}
              summary={info}
              className="detail-poster"
              fallbackClassName="detail-poster-fallback"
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
            {displayRemarks(info.remarks) && <span>{displayRemarks(info.remarks)}</span>}
            {detail?.area && <span>{detail.area}</span>}
            {Number(detail?.score) > 0 && detail && <span>评分 {detail.score}</span>}
            {detail?.updatedAt && <span>更新 {detail.updatedAt}</span>}
          </div>

          {(detail?.director || detail?.actors) && (
            <div className="detail-meta">
              {detail.director && <span>导演：{detail.director}</span>}
              {detail.actors && <span>主演：{detail.actors}</span>}
            </div>
          )}

          {/* The one thing to do on this page, so it is the only large button (Netflix / Plex style). */}
          {playTarget && (
            <div className="detail-actions">
              <button
                type="button"
                className="btn primary detail-play"
                onClick={() => onPlayEpisode(playTarget.sourceIndex, playTarget.episodeIndex)}
                data-testid="detail-play"
              >
                <Icon name="play" size={16} />
                {playTarget.resume
                  ? `继续播放 · ${playTarget.resume.episodeTitle}`
                  : site.compatibility.kind === 'huyaLive'
                    ? '立即观看'
                    : detail?.playSources[playTarget.sourceIndex]?.episodes.length === 1
                      ? '立即播放'
                      : `立即播放 · ${detail?.playSources[playTarget.sourceIndex]?.episodes[playTarget.episodeIndex]?.title ?? ''}`}
              </button>
            </div>
          )}

          {detail?.content && <p className="detail-content">{detail.content}</p>}

          {(site.compatibility.kind === 'woggCloud' ||
            detail?.playSources.some((item) =>
              item.episodes.some((episode) => isWoggEpisode(episode.rawURL))
            )) && (
            <div
              className="banner warn"
              data-testid="cloud-preview-note"
              style={{ marginBottom: 14 }}
              title="公开分享解析本身无需登录；夸克登录不会绕过官方试看限制。不转存、不写入或删除网盘文件；时长与清晰度以网盘实际返回为准，HTML5 仅支持 MP4/M3U8。"
            >
              云盘线路仅解析官方公开分享；登录不绕过试看限制，预览可能有时长限制，仅支持 MP4 / M3U8。
            </div>
          )}

          {site.compatibility.kind === 'huyaLive' && (
            <div className="detail-meta">
              <a className="btn primary" href={`https://www.huya.com/${info.id}`} target="_blank" rel="noreferrer">
                在虎牙官网观看
              </a>
              {detail && detail.playSources.length > 0 && <span>应用内 HLS 播放可能受虎牙线路限制。</span>}
            </div>
          )}
          {detail && detail.playSources.length === 0 && (
            <div className="banner warn">
              {site.compatibility.kind === 'huyaLive'
                ? '该直播间当前没有可用的公开直播线路。'
                : '接口没有返回可识别的播放线路。'}
            </div>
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
                <h3>{site.compatibility.kind === 'huyaLive' ? '直播线路' : '选集'}</h3>
                {source && (
                  <EpisodeGrid
                    episodes={source.episodes}
                    resetKey={`${site.id}:${detail.summary.id}:${sourceIndex}`}
                    selectedEpisodeIndex={selectedEpisodeIndex}
                    getPresentation={(episode) => episodePresentation(episode.rawURL, sourceKind)}
                    onSelect={(episodeIndex) => onPlayEpisode(sourceIndex, episodeIndex)}
                    buttonTestId="episode-button"
                    gridTestId="episode-grid"
                  />
                )}
                {unsupportedEpisodes.length > 0 && (
                  <div className="banner warn" style={{ marginTop: 10, marginBottom: 0 }} data-testid="unsupported-episodes">
                    该线路中有 {unsupportedEpisodes.length} 个条目不是直链 MP4/M3U8，已标记为不支持并禁用：
                    {unsupportedEpisodes
                      .slice(0, 3)
                      .map((episode) => `「${episode.title}」${episodePresentation(episode.rawURL, sourceKind).tooltip}`)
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
