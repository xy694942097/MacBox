import SwiftUI

struct DetailView: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Divider().overlay(AppTheme.border)
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                model.backToBrowseList()
            } label: {
                Label("返回列表", systemImage: "chevron.left")
            }
            .buttonStyle(GhostButtonStyle(tint: AppTheme.textPrimary))
            .accessibilityIdentifier("backButton")

            Text("影片详情")
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(AppTheme.textTertiary)

            Spacer()

            if let entry = model.selectedEntry {
                Text(entry.site.name)
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    @ViewBuilder
    private var content: some View {
        switch model.detailState {
        case .idle:
            EmptyView()
        case .loading:
            VStack(spacing: 14) {
                if let summary = model.detailSummary {
                    Text(summary.name)
                        .font(.system(size: 22, weight: .bold))
                        .foregroundStyle(AppTheme.textPrimary)
                        .lineLimit(1)
                }
                ProgressView()
                    .controlSize(.regular)
                    .tint(AppTheme.accent)
                Text("正在加载影片详情…")
                    .font(.system(size: 13))
                    .foregroundStyle(AppTheme.textSecondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityIdentifier("detailLoading")
        case .failed(let message):
            ErrorStateView(
                title: "加载影片详情失败",
                message: message,
                retryTitle: "重试",
                onRetry: { model.retryDetail() },
                accessibilityID: "detailError"
            )
        case .loaded:
            if let detail = model.loadedDetail {
                detailContent(detail)
            } else {
                ErrorStateView(
                    title: "没有可显示的详情",
                    message: "详情数据为空，请返回列表重试。",
                    retryTitle: "重试",
                    onRetry: { model.retryDetail() },
                    accessibilityID: "detailEmpty"
                )
            }
        }
    }

    private func detailContent(_ detail: CMSVideoDetail) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                headerSection(detail)
                Divider().overlay(AppTheme.border)
                sourcesAndEpisodes(detail)
            }
            .padding(.horizontal, 28)
            .padding(.top, 20)
            .padding(.bottom, 34)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityIdentifier("detailView")
    }

    private func headerSection(_ detail: CMSVideoDetail) -> some View {
        HStack(alignment: .top, spacing: 24) {
            PosterView(url: detail.summary.posterURL, cornerRadius: 14)
                .frame(width: 188)
                .shadow(color: AppTheme.shadow, radius: 18, x: 0, y: 8)

            VStack(alignment: .leading, spacing: 12) {
                Text(detail.summary.name)
                    .font(.system(size: 29, weight: .bold))
                    .foregroundStyle(AppTheme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("detailTitle")

                if !metaPills(detail).isEmpty {
                    HStack(spacing: 7) {
                        ForEach(Array(metaPills(detail).enumerated()), id: \.offset) { _, pill in
                            InfoPill(text: pill.0, tint: pill.1)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    if let director = detail.director, !director.isEmpty {
                        metaLine("导演", director)
                    }
                    if let actors = detail.actors, !actors.isEmpty {
                        metaLine("主演", actors)
                    }
                    if let area = detail.area, !area.isEmpty {
                        metaLine("地区", area)
                    }
                    if let language = detail.language, !language.isEmpty {
                        metaLine("语言", language)
                    }
                    if let updated = detail.updatedAt, !updated.isEmpty {
                        metaLine("更新", updated)
                    }
                }

                if let content = detail.content, !content.isEmpty {
                    Text(content)
                        .font(.system(size: 13))
                        .foregroundStyle(AppTheme.textSecondary)
                        .lineSpacing(4.5)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .accessibilityIdentifier("detailSynopsis")
                } else {
                    Text("接口未提供简介。")
                        .font(.system(size: 12.5))
                        .foregroundStyle(AppTheme.textTertiary)
                }

                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func metaPills(_ detail: CMSVideoDetail) -> [(String, Color)] {
        var pills: [(String, Color)] = []
        if let score = detail.score, !score.isEmpty {
            pills.append(("评分 \(score)", AppTheme.accent))
        }
        if let remarks = detail.summary.remarks, !remarks.isEmpty {
            pills.append((remarks, AppTheme.info))
        }
        if let year = detail.summary.year, !year.isEmpty {
            pills.append((year, AppTheme.textSecondary))
        }
        if let typeName = detail.summary.typeName, !typeName.isEmpty {
            pills.append((typeName, AppTheme.textSecondary))
        }
        return pills
    }

    private func metaLine(_ label: String, _ value: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(AppTheme.textTertiary)
                .frame(width: 32, alignment: .leading)
            Text(value)
                .font(.system(size: 12.5))
                .foregroundStyle(AppTheme.textSecondary)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    private func sourcesAndEpisodes(_ detail: CMSVideoDetail) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text("播放与选集")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Spacer()
                if !detail.playSources.isEmpty {
                    let totalEpisodes = detail.playSources.reduce(0) { $0 + $1.episodes.count }
                    Text("\(detail.playSources.count) 条线路 · 共 \(totalEpisodes) 集")
                        .font(.system(size: 11.5))
                        .foregroundStyle(AppTheme.textTertiary)
                }
            }

            if detail.playSources.isEmpty {
                noEpisodesPanel
            } else {
                let sources = detail.playSources
                let activeIndex = min(max(model.selectedSourceIndex, 0), sources.count - 1)

                if sources.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(sources) { source in
                                SourceChip(
                                    title: source.name,
                                    selected: source.id == activeIndex,
                                    identifier: "source-\(source.id)"
                                ) {
                                    model.selectSource(source.id)
                                }
                            }
                        }
                    }
                } else {
                    HStack(spacing: 7) {
                        Text("播放线路")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(AppTheme.textTertiary)
                        StatusBadge(text: sources[0].name, color: AppTheme.accent, background: AppTheme.accentSoft, icon: "rectangle.stack")
                    }
                }

                if sources.indices.contains(activeIndex) {
                    let source = sources[activeIndex]
                    LazyVGrid(
                        columns: [GridItem(.adaptive(minimum: 124, maximum: 190), spacing: 10, alignment: .top)],
                        alignment: .leading,
                        spacing: 10
                    ) {
                        ForEach(source.episodes) { episode in
                            EpisodeButton(episode: episode, sourceIndex: activeIndex) {
                                model.openPlayer(sourceIndex: activeIndex, episodeIndex: episode.id)
                            }
                        }
                    }
                    .accessibilityIdentifier("episodeGrid")

                    Text(episodeHintText)
                        .font(.system(size: 11))
                        .foregroundStyle(AppTheme.textTertiary)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var episodeHintText: String {
        if let entry = model.selectedEntry, case .woggCloud = entry.site.compatibility {
            return "点击选集后解析玩偶哥哥详情页中的夸克网盘分享并交给系统播放器；未登录使用官方公共分享预览，扫码登录后使用本机会话刷新播放地址。百度网盘等暂不支持。"
        }
        return "点击选集开始播放。MP4 与 M3U8 由系统播放器直接播放；不支持的格式会在播放页说明原因，不会静默失败。"
    }

    private var noEpisodesPanel: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(AppTheme.warning)
                .padding(.top, 1)
            VStack(alignment: .leading, spacing: 4) {
                Text("暂无可播放剧集")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                Text("详情接口没有返回可识别的播放地址（vod_play_url / 云盘分享视频），或返回的地址为空。")
                    .font(.system(size: 12.5))
                    .foregroundStyle(AppTheme.textSecondary)
                    .lineSpacing(3)
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .surfacePanel(cornerRadius: 12, fill: AppTheme.warningSoft.opacity(0.55), border: AppTheme.warning.opacity(0.3))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("noEpisodes")
    }
}

private struct InfoPill: View {
    let text: String
    var tint: Color = AppTheme.textSecondary

    var body: some View {
        Text(text)
            .font(.system(size: 11.5, weight: .semibold))
            .foregroundStyle(tint)
            .lineLimit(1)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(
                Capsule(style: .continuous)
                    .fill(AppTheme.surfaceElevated)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(AppTheme.border, lineWidth: 1)
            )
    }
}

private struct SourceChip: View {
    let title: String
    let selected: Bool
    let identifier: String
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "rectangle.stack.fill")
                    .font(.system(size: 10, weight: .semibold))
                Text(title)
                    .font(.system(size: 12.5, weight: selected ? .semibold : .medium))
                    .lineLimit(1)
            }
            .foregroundStyle(selected ? AppTheme.accentOn : AppTheme.textSecondary)
            .padding(.horizontal, 13)
            .padding(.vertical, 8)
            .background(
                Capsule(style: .continuous)
                    .fill(selected ? AppTheme.accent : (hovering ? AppTheme.surfaceHover : AppTheme.surface))
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(selected ? Color.clear : AppTheme.border, lineWidth: 1)
            )
            .contentShape(Capsule(style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier(identifier)
    }
}

private struct EpisodeButton: View {
    let episode: CMSEpisode
    let sourceIndex: Int
    let action: () -> Void

    @State private var hovering = false

    private var format: MediaFormat {
        episode.mediaFormat
    }

    private var isCloudEpisode: Bool {
        WoggEpisodeURL.parse(episode.rawURL) != nil
    }

    private var isPlayableEpisode: Bool {
        isCloudEpisode || format.isPlayable
    }

    private var badgeText: String {
        isCloudEpisode ? "夸克" : format.badgeText
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: isPlayableEpisode ? "play.circle.fill" : "exclamationmark.triangle.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(isPlayableEpisode ? AppTheme.accent : AppTheme.warning)
                Text(episode.title)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(AppTheme.textPrimary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(badgeText)
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(isPlayableEpisode ? AppTheme.textSecondary : AppTheme.warning)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(isPlayableEpisode ? AppTheme.surfaceElevated : AppTheme.warningSoft)
                    )
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 10)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(hovering ? AppTheme.surfaceHover : AppTheme.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(hovering ? AppTheme.accentBorder : AppTheme.border, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier("episode-\(sourceIndex)-\(episode.id)")
        .accessibilityLabel("\(episode.title)，\(badgeText)")
    }
}
