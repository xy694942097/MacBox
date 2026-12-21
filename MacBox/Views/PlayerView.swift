import AVKit
import AppKit
import Combine
import SwiftUI

struct PlayerView: View {
    @EnvironmentObject private var model: AppModel
    let context: PlaybackContext
    @StateObject private var playerModel = PlayerModel()
    @State private var keyMonitor: Any?
    @State private var isFullscreen = false

    var body: some View {
        VStack(spacing: 0) {
            topBar
            Divider().overlay(AppTheme.border)
            HStack(alignment: .top, spacing: 20) {
                VStack(alignment: .leading, spacing: 14) {
                    videoStage
                    controlBar
                }
                .frame(maxWidth: .infinity, alignment: .topLeading)

                episodeSidePanel
            }
            .padding(.horizontal, 24)
            .padding(.top, 18)
            .padding(.bottom, 22)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: context.id) {
            if context.requiresCloudResolution {
                if let resolvedURL = context.resolvedURL {
                    playerModel.load(rawURL: resolvedURL.absoluteString)
                } else {
                    playerModel.stop()
                }
            } else {
                playerModel.load(rawURL: context.episode.rawURL)
            }
        }
        .onAppear {
            installKeyMonitor()
            isFullscreen = NSApp.keyWindow?.styleMask.contains(.fullScreen) ?? false
        }
        .onDisappear {
            removeKeyMonitor()
            playerModel.stop()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didEnterFullScreenNotification)) { _ in
            isFullscreen = true
        }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didExitFullScreenNotification)) { _ in
            isFullscreen = false
        }
    }

    private var topBar: some View {
        HStack(spacing: 12) {
            Button {
                model.backToDetail()
            } label: {
                Label("返回详情", systemImage: "chevron.left")
            }
            .buttonStyle(GhostButtonStyle(tint: AppTheme.textPrimary))
            .accessibilityIdentifier("playerBackButton")

            VStack(alignment: .leading, spacing: 2) {
                Text(context.detail.summary.name)
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)
                    .lineLimit(1)
                    .accessibilityIdentifier("playerTitle")
                Text("\(context.source.name) · \(context.episode.title)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textSecondary)
                    .lineLimit(1)
                    .accessibilityIdentifier("playerEpisodeLabel")
            }

            Spacer()

            if let quality = context.qualityLabel, context.requiresCloudResolution {
                StatusBadge(
                    text: quality,
                    color: AppTheme.info,
                    background: AppTheme.infoSoft,
                    icon: "cloud.fill"
                )
                .accessibilityIdentifier("playerQualityBadge")
            }

            let badgeFormat = context.resolvedFormat ?? playerModel.format
            StatusBadge(
                text: badgeFormat.badgeText,
                color: badgeFormat.isPlayable ? AppTheme.success : AppTheme.warning,
                background: badgeFormat.isPlayable ? AppTheme.successSoft : AppTheme.warningSoft,
                icon: badgeFormat.isPlayable ? "play.fill" : "exclamationmark.triangle.fill"
            )
            .accessibilityIdentifier("playerFormatBadge")
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 12)
    }

    private var videoStage: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(AppTheme.playerStage)

            if context.requiresCloudResolution && (model.isResolvingPlayback || !context.isReadyToPlay && model.playbackResolveError == nil) {
                cloudResolvingOverlay
            } else if context.requiresCloudResolution, let message = model.playbackResolveError {
                cloudFailureOverlay(message: message)
            } else if case .failed(let message) = playerModel.phase {
                failureOverlay(message: message)
            } else if playerModel.phase == .idle {
                ProgressView()
                    .controlSize(.regular)
                    .tint(AppTheme.playerText)
            } else {
                PlayerSurfaceView(player: playerModel.player)
                    .accessibilityIdentifier("videoSurface")

                if playerModel.phase == .loading || playerModel.phase == .buffering {
                    VStack(spacing: 9) {
                        ProgressView()
                            .controlSize(.regular)
                            .tint(AppTheme.playerText)
                        Text(playerModel.statusMessage)
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(AppTheme.playerText)
                    }
                    .padding(.horizontal, 20)
                    .padding(.vertical, 14)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(AppTheme.playerScrim)
                    )
                    .accessibilityIdentifier("playerBufferingOverlay")
                }
            }
        }
        .aspectRatio(16.0 / 9.0, contentMode: .fit)
        .frame(maxWidth: .infinity)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(AppTheme.border, lineWidth: 1)
        )
    }

    private var cloudResolvingOverlay: some View {
        VStack(spacing: 10) {
            ProgressView()
                .controlSize(.regular)
                .tint(AppTheme.playerText)
            Text("正在解析夸克云盘播放地址…")
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(AppTheme.playerText)
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(AppTheme.playerScrim)
        )
        .accessibilityIdentifier("cloudResolutionLoading")
    }

    private func cloudFailureOverlay(message: String) -> some View {
        VStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(AppTheme.playerOverlayDanger.opacity(0.18))
                    .frame(width: 66, height: 66)
                Image(systemName: "cloud.fill")
                    .overlay(Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 11)).offset(x: 12, y: 12))
                    .font(.system(size: 26, weight: .medium))
                    .foregroundStyle(AppTheme.playerOverlayDanger)
            }
            Text("云盘播放地址解析失败")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(AppTheme.playerText)
            Text(message)
                .font(.system(size: 13))
                .foregroundStyle(AppTheme.playerTextSecondary)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 480)
                .textSelection(.enabled)
                .accessibilityIdentifier("cloudResolutionError")
            HStack(spacing: 10) {
                Button {
                    model.retryPlaybackResolution()
                } label: {
                    Label("重试", systemImage: "arrow.clockwise")
                }
                .buttonStyle(PlayerOverlayButtonStyle())
                .accessibilityIdentifier("cloudResolutionRetryButton")
                Button {
                    model.openQuarkLogin()
                } label: {
                    Label("夸克网盘登录", systemImage: "qrcode")
                }
                .buttonStyle(PlayerOverlayButtonStyle())
                .accessibilityIdentifier("cloudResolutionLoginButton")
            }
            Text("也可返回详情切换其他云盘线路或选集。")
                .font(.system(size: 11.5))
                .foregroundStyle(AppTheme.playerTextTertiary)
        }
        .padding(24)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("cloudResolutionFailure")
    }

    private func failureOverlay(message: String) -> some View {
        VStack(spacing: 12) {
            ZStack {
                let overlayTone = playerModel.isUnsupportedFormat ? AppTheme.playerOverlayWarning : AppTheme.playerOverlayDanger
                Circle()
                    .fill(overlayTone.opacity(0.18))
                    .frame(width: 66, height: 66)
                Image(systemName: playerModel.isUnsupportedFormat ? "play.slash.fill" : "exclamationmark.triangle.fill")
                    .font(.system(size: 26, weight: .medium))
                    .foregroundStyle(overlayTone)
            }
            Text(playerModel.isUnsupportedFormat ? "无法播放此格式" : "视频播放失败")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(AppTheme.playerText)
            Text(message)
                .font(.system(size: 13))
                .foregroundStyle(AppTheme.playerTextSecondary)
                .multilineTextAlignment(.center)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: 480)
                .textSelection(.enabled)
            Text(playerModel.canRetry ? "可重试当前视频，或返回详情切换线路/选集。" : "请返回详情切换其他线路或选集。")
                .font(.system(size: 11.5))
                .foregroundStyle(AppTheme.playerTextTertiary)
            if playerModel.canRetry {
                Button {
                    playerModel.retry()
                } label: {
                    Label("重试", systemImage: "arrow.clockwise")
                }
                .buttonStyle(PlayerOverlayButtonStyle())
                .accessibilityIdentifier("playerRetryButton")
            }
        }
        .padding(24)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("playbackError")
    }

    private var controlBar: some View {
        VStack(spacing: 11) {
            HStack(spacing: 10) {
                Button {
                    playerModel.togglePlayPause()
                } label: {
                    Label(playerModel.playPauseTitle, systemImage: playerModel.playPauseIcon)
                        .frame(minWidth: 62)
                }
                .buttonStyle(SecondaryButtonStyle())
                .disabled(!playerModel.canControlPlayback)
                .accessibilityIdentifier("playPauseButton")
                .accessibilityLabel(playerModel.playPauseTitle)

                Button {
                    playerModel.skip(by: -10)
                } label: {
                    Image(systemName: "gobackward.10")
                        .font(.system(size: 14, weight: .semibold))
                }
                .buttonStyle(GhostButtonStyle(tint: AppTheme.textPrimary))
                .disabled(!playerModel.canControlPlayback)
                .help("快退 10 秒（←）")
                .accessibilityLabel("快退 10 秒")
                .accessibilityIdentifier("rewindButton")

                Button {
                    playerModel.skip(by: 10)
                } label: {
                    Image(systemName: "goforward.10")
                        .font(.system(size: 14, weight: .semibold))
                }
                .buttonStyle(GhostButtonStyle(tint: AppTheme.textPrimary))
                .disabled(!playerModel.canControlPlayback)
                .help("快进 10 秒（→）")
                .accessibilityLabel("快进 10 秒")
                .accessibilityIdentifier("forwardButton")

                Button {
                    playPreviousEpisode()
                } label: {
                    Image(systemName: "backward.end.fill")
                        .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(GhostButtonStyle(tint: hasPreviousEpisode ? AppTheme.textPrimary : AppTheme.textTertiary))
                .disabled(!hasPreviousEpisode)
                .help("上一集（[）")
                .accessibilityLabel("上一集")
                .accessibilityIdentifier("previousEpisodeButton")

                Button {
                    playNextEpisode()
                } label: {
                    Image(systemName: "forward.end.fill")
                        .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(GhostButtonStyle(tint: hasNextEpisode ? AppTheme.textPrimary : AppTheme.textTertiary))
                .disabled(!hasNextEpisode)
                .help("下一集（]）")
                .accessibilityLabel("下一集")
                .accessibilityIdentifier("nextEpisodeButton")

                Button {
                    if context.requiresCloudResolution {
                        model.retryPlaybackResolution()
                    } else {
                        playerModel.retry()
                    }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(GhostButtonStyle())
                .disabled(context.requiresCloudResolution ? model.isResolvingPlayback : !playerModel.canRetry)
                .help("重新解析并加载当前视频")
                .accessibilityLabel("重新加载")
                .accessibilityIdentifier("playerReloadButton")

                Slider(
                    value: Binding(
                        get: { playerModel.elapsed },
                        set: { playerModel.seek(to: $0) }
                    ),
                    in: 0...max(playerModel.duration, 0.01)
                )
                .tint(AppTheme.accent)
                .disabled(!(playerModel.duration.isFinite && playerModel.duration > 0) || !playerModel.canControlPlayback)
                .accessibilityIdentifier("playbackSlider")

                Text(playerModel.progressText)
                    .font(.system(size: 12, weight: .medium, design: .monospaced))
                    .foregroundStyle(AppTheme.textSecondary)
                    .monospacedDigit()
                    .accessibilityIdentifier("playbackProgress")
            }

            HStack(spacing: 10) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 7, height: 7)
                Text(playerModel.statusMessage)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(statusTextColor)
                    .accessibilityIdentifier("playbackStatus")
                if playerModel.phase == .loading || playerModel.phase == .buffering {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(AppTheme.textSecondary)
                }
                Spacer(minLength: 8)

                Image(systemName: playerModel.volume <= 0.001 ? "speaker.slash.fill" : "speaker.wave.2.fill")
                    .font(.system(size: 11.5))
                    .foregroundStyle(AppTheme.textSecondary)
                    .accessibilityHidden(true)
                Slider(
                    value: Binding(
                        get: { playerModel.volume },
                        set: { playerModel.setVolume($0) }
                    ),
                    in: 0...1
                )
                .frame(width: 74)
                .tint(AppTheme.accent)
                .accessibilityLabel("音量")
                .accessibilityIdentifier("volumeSlider")

                Menu {
                    ForEach(PlayerModel.availableRates, id: \.self) { rate in
                        Button {
                            playerModel.setPlaybackRate(rate)
                        } label: {
                            if abs(rate - playerModel.playbackRate) < 0.001 {
                                Label(Self.rateOptionTitle(rate), systemImage: "checkmark")
                            } else {
                                Text(Self.rateOptionTitle(rate))
                            }
                        }
                    }
                } label: {
                    Text("倍速 \(playerModel.playbackRateLabel)")
                        .font(.system(size: 11.5, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(AppTheme.textPrimary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(AppTheme.surfaceElevated)
                        )
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("播放速度")
                .accessibilityLabel("播放速度 \(playerModel.playbackRateLabel)")
                .accessibilityIdentifier("speedButton")

                Button {
                    toggleFullscreen()
                } label: {
                    Label(isFullscreen ? "退出全屏" : "全屏", systemImage: isFullscreen ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                        .font(.system(size: 11.5, weight: .medium))
                }
                .buttonStyle(SecondaryButtonStyle())
                .help("全屏（F）")
                .accessibilityLabel(isFullscreen ? "退出全屏" : "全屏")
                .accessibilityIdentifier("fullscreenButton")

                Text(playerModel.resolvedURL?.host ?? "尚未解析播放地址")
                    .font(.system(size: 11))
                    .foregroundStyle(AppTheme.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 130, alignment: .trailing)
            }

            Text("快捷键：空格 播放/暂停 · ←/→ 快退/快进 10 秒 · ↑/↓ 音量 · F 全屏 · [ / ] 上一集/下一集 · Esc 返回")
                .font(.system(size: 10.5))
                .foregroundStyle(AppTheme.textTertiary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("playerShortcutHint")
        }
        .padding(14)
        .surfacePanel(cornerRadius: 14)
    }

    private var statusColor: Color {
        switch playerModel.phase {
        case .playing: return AppTheme.success
        case .loading, .buffering: return AppTheme.info
        case .paused: return AppTheme.textSecondary
        case .ended: return AppTheme.accent
        case .failed: return AppTheme.danger
        case .idle: return AppTheme.textTertiary
        }
    }

    private var statusTextColor: Color {
        switch playerModel.phase {
        case .failed: return AppTheme.danger
        case .idle: return AppTheme.textSecondary
        default: return AppTheme.textPrimary
        }
    }

    private var episodeSidePanel: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("播放信息")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(AppTheme.textPrimary)

                infoRow("影片", context.detail.summary.name)
                infoRow("线路", context.source.name)
                infoRow("选集", context.episode.title)
                let badgeFormat = context.resolvedFormat ?? playerModel.format
                infoRow("格式", badgeFormat.isPlayable ? badgeFormat.badgeText : "\(badgeFormat.badgeText)（\(badgeFormat.unsupportedReason ?? "不支持")）")
                if context.requiresCloudResolution {
                    infoRow("清晰度", context.qualityLabel ?? (model.isResolvingPlayback ? "正在解析…" : "未解析"))
                    infoRow("会话", context.usedQuarkSession ? "使用本机夸克网盘登录会话" : (model.isQuarkLoggedIn ? "已登录，等待刷新" : "未登录（官方公共分享预览）"))
                    infoRow("地址", cloudAddressDisplay, monospaced: true)
                } else {
                    infoRow("地址", context.episode.rawURL.isEmpty ? "（空）" : context.episode.rawURL, monospaced: true)
                }

                if context.detail.playSources.count > 1 {
                    Divider().overlay(AppTheme.border)
                    Text("切换线路")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    VStack(spacing: 6) {
                        ForEach(context.detail.playSources) { source in
                            PlayerSourceRow(
                                source: source,
                                selected: source.id == context.sourceIndex,
                                identifier: "playerSource-\(source.id)"
                            ) {
                                switchSource(to: source.id)
                            }
                        }
                    }
                }

                Divider().overlay(AppTheme.border)

                HStack(alignment: .firstTextBaseline) {
                    Text("选集")
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(AppTheme.textPrimary)
                    Spacer()
                    Text("\(context.source.episodes.count) 集")
                        .font(.system(size: 11))
                        .foregroundStyle(AppTheme.textTertiary)
                }

                VStack(spacing: 6) {
                    ForEach(context.source.episodes) { episode in
                        PlayerEpisodeRow(
                            episode: episode,
                            selected: episode.id == context.episodeIndex,
                            identifier: "playerEpisode-\(context.sourceIndex)-\(episode.id)"
                        ) {
                            model.switchPlayback(sourceIndex: context.sourceIndex, episodeIndex: episode.id)
                        }
                    }
                }
            }
            .padding(16)
        }
        .surfacePanel(cornerRadius: 16)
        .frame(width: 286)
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private var cloudAddressDisplay: String {
        if let resolved = context.resolvedURL {
            return resolved.host ?? "云盘播放地址已解析"
        }
        return model.isResolvingPlayback ? "正在解析云盘地址…" : "尚未解析"
    }

    private func infoRow(_ label: String, _ value: String, monospaced: Bool = false) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundStyle(AppTheme.textTertiary)
                .frame(width: 30, alignment: .leading)
            Text(value)
                .font(.system(size: 12, design: monospaced ? .monospaced : .default))
                .foregroundStyle(AppTheme.textSecondary)
                .lineLimit(monospaced ? 3 : 2)
                .truncationMode(.middle)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
    }

    private var hasPreviousEpisode: Bool {
        context.episodeIndex > 0
    }

    private var hasNextEpisode: Bool {
        context.episodeIndex + 1 < context.source.episodes.count
    }

    private func playPreviousEpisode() {
        // Read the live playback context from AppModel: the local key monitor
        // closure captures `self` once in onAppear, so `context` here could be
        // stale after episode switches.
        guard let current = model.playback, current.episodeIndex > 0 else { return }
        model.switchPlayback(sourceIndex: current.sourceIndex, episodeIndex: current.episodeIndex - 1)
    }

    private func playNextEpisode() {
        guard let current = model.playback,
              current.episodeIndex + 1 < current.source.episodes.count else { return }
        model.switchPlayback(sourceIndex: current.sourceIndex, episodeIndex: current.episodeIndex + 1)
    }

    private static func rateOptionTitle(_ rate: Double) -> String {
        PlayerModel.rateLabel(rate)
    }

    private func toggleFullscreen() {
        guard let window = NSApp.keyWindow ?? NSApp.windows.first(where: { $0.isVisible }) else { return }
        window.toggleFullScreen(nil)
    }

    private func installKeyMonitor() {
        guard keyMonitor == nil else { return }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            handleKeyEvent(event)
        }
    }

    private func removeKeyMonitor() {
        if let keyMonitor {
            NSEvent.removeMonitor(keyMonitor)
            self.keyMonitor = nil
        }
    }

    private func handleKeyEvent(_ event: NSEvent) -> NSEvent? {
        guard event.modifierFlags.intersection([.command, .option, .control]).isEmpty else {
            return event
        }
        switch event.keyCode {
        case 49: // space
            playerModel.togglePlayPause()
            return nil
        case 123: // left arrow
            playerModel.skip(by: -10)
            return nil
        case 124: // right arrow
            playerModel.skip(by: 10)
            return nil
        case 126: // up arrow
            playerModel.adjustVolume(by: 0.1)
            return nil
        case 125: // down arrow
            playerModel.adjustVolume(by: -0.1)
            return nil
        case 3: // F
            toggleFullscreen()
            return nil
        case 33: // [
            playPreviousEpisode()
            return nil
        case 30: // ]
            playNextEpisode()
            return nil
        case 53: // escape
            let window = NSApp.keyWindow ?? NSApp.windows.first(where: { $0.isVisible })
            if window?.styleMask.contains(.fullScreen) == true {
                toggleFullscreen()
            } else {
                model.backToDetail()
            }
            return nil
        default:
            return event
        }
    }

    private func switchSource(to index: Int) {
        guard let detail = model.loadedDetail,
              detail.playSources.indices.contains(index),
              !detail.playSources[index].episodes.isEmpty else { return }
        let targetEpisode = min(context.episodeIndex, detail.playSources[index].episodes.count - 1)
        model.switchPlayback(sourceIndex: index, episodeIndex: targetEpisode)
    }
}

private struct PlayerSourceRow: View {
    let source: CMSPlaySource
    let selected: Bool
    let identifier: String
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(selected ? AppTheme.accent : AppTheme.textTertiary)
                Text(source.name)
                    .font(.system(size: 12.5, weight: selected ? .semibold : .regular))
                    .foregroundStyle(AppTheme.textPrimary)
                    .lineLimit(1)
                Spacer()
                Text("\(source.episodes.count) 集")
                    .font(.system(size: 10.5))
                    .foregroundStyle(AppTheme.textTertiary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(selected ? AppTheme.accentSoft : (hovering ? AppTheme.surfaceHover : Color.clear))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(selected ? AppTheme.accentBorder : Color.clear, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier(identifier)
    }
}

private struct PlayerEpisodeRow: View {
    let episode: CMSEpisode
    let selected: Bool
    let identifier: String
    let action: () -> Void

    @State private var hovering = false

    private var isCloudEpisode: Bool {
        WoggEpisodeURL.parse(episode.rawURL) != nil
    }

    private var isPlayableEpisode: Bool {
        isCloudEpisode || episode.mediaFormat.isPlayable
    }

    private var episodeBadge: String {
        isCloudEpisode ? "夸克" : episode.mediaFormat.badgeText
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: selected ? "play.circle.fill" : (isPlayableEpisode ? "play.circle" : "exclamationmark.triangle"))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(selected ? AppTheme.accentOn : (isPlayableEpisode ? AppTheme.textSecondary : AppTheme.warning))
                Text(episode.title)
                    .font(.system(size: 12.5, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? AppTheme.accentOn : AppTheme.textPrimary)
                    .lineLimit(1)
                Spacer()
                Text(episodeBadge)
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundStyle(selected ? AppTheme.accentOn.opacity(0.75) : AppTheme.textTertiary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(selected ? AppTheme.accentOn.opacity(0.14) : AppTheme.surfaceElevated)
                    )
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(selected ? AppTheme.accent : (hovering ? AppTheme.surfaceHover : AppTheme.surface))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(selected ? Color.clear : AppTheme.border, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityIdentifier(identifier)
    }
}


/// AppKit AVPlayerView host. The SwiftUI `VideoPlayer` wrapper from _AVKit_SwiftUI
/// triggers a Swift runtime crash during metadata initialization on this macOS
/// build, so the player surface embeds AVPlayerView directly.
struct PlayerSurfaceView: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.player = player
        view.controlsStyle = .none
        view.videoGravity = .resizeAspect
        view.allowsPictureInPicturePlayback = false
        return view
    }

    func updateNSView(_ nsView: AVPlayerView, context: Context) {
        if nsView.player !== player {
            nsView.player = player
        }
    }
}
