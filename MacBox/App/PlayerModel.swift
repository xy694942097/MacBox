import AVFoundation
import Combine
import Foundation

@MainActor
final class PlayerModel: ObservableObject {
    enum Phase: Equatable {
        case idle
        case loading
        case buffering
        case playing
        case paused
        case ended
        case failed(String)
    }

    let player = AVPlayer()

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var statusMessage: String = "等待播放"
    @Published private(set) var elapsed: Double = 0
    @Published private(set) var duration: Double = 0
    @Published private(set) var format: MediaFormat = .httpOther
    @Published private(set) var errorMessage: String?
    @Published private(set) var currentRawURL: String = ""
    @Published private(set) var resolvedURL: URL?
    @Published private(set) var playbackRate: Double = 1.0
    @Published private(set) var volume: Double = 1.0

    static let availableRates: [Double] = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0]

    private var timeObserver: Any?
    private var timeControlObservation: NSKeyValueObservation?
    private var itemStatusObservation: NSKeyValueObservation?
    private var notificationTokens: [NSObjectProtocol] = []
    private weak var currentItem: AVPlayerItem?
    private var wantsToPlay = false
    private var isEnded = false
    private var timeoutTask: Task<Void, Never>?

    init() {
        player.automaticallyWaitsToMinimizeStalling = true
        player.volume = 1.0
        let interval = CMTime(seconds: 0.25, preferredTimescale: 600)
        timeObserver = player.addPeriodicTimeObserver(forInterval: interval, queue: .main) { [weak self] time in
            Task { @MainActor [weak self] in
                self?.handleTime(time)
            }
        }
        timeControlObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] player, _ in
            let status = player.timeControlStatus
            Task { @MainActor [weak self] in
                self?.handleTimeControlStatus(status)
            }
        }
    }

    deinit {
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
        }
        timeControlObservation?.invalidate()
        itemStatusObservation?.invalidate()
        for token in notificationTokens {
            NotificationCenter.default.removeObserver(token)
        }
    }

    // MARK: - Derived UI text

    var progressText: String {
        let elapsedText = Self.formatTime(elapsed)
        if duration.isFinite && duration > 0 {
            return "\(elapsedText) / \(Self.formatTime(duration))"
        }
        return "\(elapsedText) / --:--"
    }

    var playPauseTitle: String {
        switch phase {
        case .playing: return "暂停"
        case .ended: return "重播"
        default: return "播放"
        }
    }

    var playPauseIcon: String {
        switch phase {
        case .playing: return "pause.fill"
        case .ended: return "arrow.counterclockwise"
        default: return "play.fill"
        }
    }

    var isFailed: Bool {
        if case .failed = phase { return true }
        return false
    }

    var isUnsupportedFormat: Bool {
        !format.isPlayable
    }

    var canControlPlayback: Bool {
        if case .failed = phase { return false }
        return phase != .idle
    }

    var canRetry: Bool {
        isFailed && format.isPlayable && !currentRawURL.isEmpty
    }

    // MARK: - Loading

    func load(rawURL: String) {
        cancelTimeout()
        cleanupItemObservers()
        player.pause()
        player.replaceCurrentItem(with: nil)
        currentItem = nil
        isEnded = false
        elapsed = 0
        duration = 0
        errorMessage = nil
        currentRawURL = rawURL
        resolvedURL = nil

        switch MediaURLResolver.resolve(rawURL) {
        case .failure(let error):
            format = MediaURLResolver.classify(rawURL)
            wantsToPlay = false
            errorMessage = error.localizedDescription
            phase = .failed(error.localizedDescription)
            statusMessage = "无法播放"
        case .success(let media):
            format = media.format
            resolvedURL = media.url
            wantsToPlay = true
            phase = .loading
            statusMessage = "正在加载视频…"

            let item = AVPlayerItem(url: media.url)
            currentItem = item
            observe(item: item)
            player.replaceCurrentItem(with: item)
            player.volume = Float(volume)
            startPlaybackAtCurrentRate()
            startTimeout()
        }
    }

    func retry() {
        guard !currentRawURL.isEmpty else { return }
        load(rawURL: currentRawURL)
    }

    func stop() {
        wantsToPlay = false
        cancelTimeout()
        cleanupItemObservers()
        player.pause()
        player.replaceCurrentItem(with: nil)
        currentItem = nil
        isEnded = false
        phase = .idle
        statusMessage = "等待播放"
        elapsed = 0
        duration = 0
        errorMessage = nil
    }

    // MARK: - Controls

    func togglePlayPause() {
        switch phase {
        case .failed, .idle:
            return
        case .ended:
            isEnded = false
            wantsToPlay = true
            elapsed = 0
            player.seek(to: .zero)
            startPlaybackAtCurrentRate()
            phase = .buffering
            statusMessage = "正在缓冲…"
        case .playing:
            wantsToPlay = false
            player.pause()
            phase = .paused
            statusMessage = "已暂停"
        case .loading, .buffering, .paused:
            wantsToPlay = true
            startPlaybackAtCurrentRate()
        }
    }

    /// Play using the selected speed. AVPlayer resets rate to 0 while paused,
    /// so every resume applies the stored playback rate explicitly.
    private func startPlaybackAtCurrentRate() {
        if playbackRate == 1.0 {
            player.play()
        } else {
            player.playImmediately(atRate: Float(playbackRate))
        }
    }

    func setPlaybackRate(_ rate: Double) {
        guard Self.availableRates.contains(rate) else { return }
        playbackRate = rate
        if wantsToPlay && !isEnded && !isFailed {
            player.rate = Float(rate)
        }
    }

    func cyclePlaybackRate() {
        let rates = Self.availableRates
        let current = rates.firstIndex(where: { abs($0 - playbackRate) < 0.001 }) ?? 2
        setPlaybackRate(rates[(current + 1) % rates.count])
    }

    static func rateLabel(_ rate: Double) -> String {
        if abs(rate * 10 - round(rate * 10)) < 0.001 {
            return String(format: "%.1fx", rate)
        }
        return String(format: "%.2fx", rate)
    }

    var playbackRateLabel: String {
        Self.rateLabel(playbackRate)
    }

    func skip(by seconds: Double) {
        guard canControlPlayback else { return }
        let base = elapsed.isFinite ? elapsed : 0
        if duration.isFinite && duration > 0 {
            seek(to: base + seconds)
        } else {
            let target = max(0, base + seconds)
            elapsed = target
            player.seek(to: CMTime(seconds: target, preferredTimescale: 600))
        }
    }

    func setVolume(_ value: Double) {
        let clamped = min(max(value, 0), 1)
        volume = clamped
        player.volume = Float(clamped)
    }

    func adjustVolume(by delta: Double) {
        setVolume(volume + delta)
    }

    func seek(to seconds: Double) {
        guard duration.isFinite, duration > 0 else { return }
        let clamped = min(max(seconds, 0), duration)
        elapsed = clamped
        if isEnded && clamped < duration {
            isEnded = false
            phase = .paused
            statusMessage = "已暂停"
        }
        player.seek(to: CMTime(seconds: clamped, preferredTimescale: 600))
    }

    // MARK: - Item observation

    private func observe(item: AVPlayerItem) {
        itemStatusObservation = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            Task { @MainActor [weak self] in
                guard let self, self.currentItem === item else { return }
                self.handleItemStatus(item)
            }
        }

        let center = NotificationCenter.default
        notificationTokens.append(center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.currentItem === item else { return }
                self.handleEnded()
            }
        })
        notificationTokens.append(center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] notification in
            let error = notification.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? Error
            Task { @MainActor [weak self] in
                guard let self, self.currentItem === item else { return }
                self.fail(Self.describePlayerError(error))
            }
        })
        notificationTokens.append(center.addObserver(forName: .AVPlayerItemPlaybackStalled, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, self.currentItem === item, !self.isEnded else { return }
                if case .failed = self.phase { return }
                self.phase = .buffering
                self.statusMessage = "正在缓冲…"
            }
        })
    }

    private func cleanupItemObservers() {
        itemStatusObservation?.invalidate()
        itemStatusObservation = nil
        for token in notificationTokens {
            NotificationCenter.default.removeObserver(token)
        }
        notificationTokens.removeAll()
    }

    private func handleItemStatus(_ item: AVPlayerItem) {
        guard currentItem === item else { return }
        switch item.status {
        case .unknown:
            if !isFailed {
                phase = .loading
                statusMessage = "正在加载视频…"
            }
        case .readyToPlay:
            cancelTimeout()
            if item.duration.isNumeric && item.duration.seconds.isFinite && item.duration.seconds > 0 {
                duration = item.duration.seconds
            }
            if wantsToPlay && !isEnded && player.timeControlStatus == .paused {
                startPlaybackAtCurrentRate()
            }
            if !isFailed && phase != .playing {
                phase = .buffering
                statusMessage = "正在缓冲…"
            }
        case .failed:
            cancelTimeout()
            fail(Self.describePlayerError(item.error))
        @unknown default:
            break
        }
    }

    private func handleTimeControlStatus(_ status: AVPlayer.TimeControlStatus) {
        guard currentItem != nil, !isEnded, !isFailed else { return }
        switch status {
        case .playing:
            if abs(player.rate - Float(playbackRate)) > 0.001, wantsToPlay, !isEnded {
                player.rate = Float(playbackRate)
            }
            phase = .playing
            statusMessage = "正在播放"
            cancelTimeout()
        case .waitingToPlayAtSpecifiedRate:
            phase = .buffering
            statusMessage = "正在缓冲…"
        case .paused:
            if phase == .playing || phase == .buffering {
                phase = .paused
                statusMessage = "已暂停"
            }
        @unknown default:
            break
        }
    }

    private func handleTime(_ time: CMTime) {
        // Ignore late callbacks from a replaced item (e.g. after stop() or an
        // unsupported URL) so the progress display stays reset.
        guard let item = currentItem else { return }
        let seconds = time.seconds
        if seconds.isFinite && seconds >= 0 {
            elapsed = seconds
        }
        let itemDuration = item.duration.seconds
        if itemDuration.isFinite && itemDuration > 0 {
            duration = itemDuration
        }
    }

    private func handleEnded() {
        isEnded = true
        wantsToPlay = false
        phase = .ended
        statusMessage = "播放结束"
        if duration.isFinite && duration > 0 {
            elapsed = duration
        }
    }

    private func fail(_ message: String) {
        cancelTimeout()
        wantsToPlay = false
        phase = .failed(message)
        statusMessage = "加载失败"
        errorMessage = message
        player.pause()
    }

    private func startTimeout() {
        cancelTimeout()
        timeoutTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            guard !Task.isCancelled, let self else { return }
            guard let item = self.currentItem else { return }
            if item.status == .unknown || (item.status == .readyToPlay && self.player.timeControlStatus != .playing && self.elapsed == 0) {
                self.fail("加载超时：视频地址无响应，或格式不受支持")
            }
        }
    }

    private func cancelTimeout() {
        timeoutTask?.cancel()
        timeoutTask = nil
    }

    // MARK: - Formatting / errors

    static func formatTime(_ seconds: Double) -> String {
        guard seconds.isFinite, seconds >= 0 else { return "0:00" }
        let total = Int(seconds.rounded(.down))
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let secs = total % 60
        if hours > 0 {
            return String(format: "%d:%02d:%02d", hours, minutes, secs)
        }
        return String(format: "%d:%02d", minutes, secs)
    }

    static func describePlayerError(_ error: Error?) -> String {
        guard let error else {
            return "视频加载失败（未知错误）"
        }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain {
            switch nsError.code {
            case NSURLErrorTimedOut:
                return "加载超时，请检查网络或视频地址"
            case NSURLErrorCannotConnectToHost, NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed:
                return "无法连接到视频服务器"
            case NSURLErrorNotConnectedToInternet:
                return "当前没有可用的网络连接"
            case NSURLErrorNetworkConnectionLost:
                return "网络连接已中断"
            default:
                break
            }
        }
        switch nsError.code {
        case -11800:
            return "视频无法播放：地址失效、文件损坏或格式不受支持（\(nsError.localizedDescription)）"
        case -11828:
            return "格式错误：系统无法识别该视频格式"
        case -11829:
            return "格式错误：无法解析视频文件"
        case -11839, -11838:
            return "格式错误：系统缺少对应的解码器"
        case -1009:
            return "当前没有可用的网络连接"
        case -1001:
            return "加载超时，请检查网络或视频地址"
        case -1004, -1003:
            return "无法连接到视频服务器"
        default:
            return "视频加载失败：\(nsError.localizedDescription)"
        }
    }
}
