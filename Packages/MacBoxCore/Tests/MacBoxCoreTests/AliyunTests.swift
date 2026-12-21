import AVFoundation
import XCTest
@testable import MacBoxCore

private final class AliyunMockHTTPClient: HTTPClient, @unchecked Sendable {
    typealias Handler = (URLRequest) async throws -> (Data, Int)
    private let handler: Handler
    private let lock = NSLock()
    private var _requests: [URLRequest] = []

    init(handler: @escaping Handler) { self.handler = handler }

    var requests: [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return _requests
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        record(request)
        let (data, status) = try await handler(request)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json; charset=utf-8"]
        )!
        return (data, response)
    }

    private func record(_ request: URLRequest) {
        lock.lock()
        defer { lock.unlock() }
        _requests.append(request)
    }
}

private func aliyunJSON(_ object: Any, status: Int = 200) -> (Data, Int) {
    (try! JSONSerialization.data(withJSONObject: object), status)
}

private let aliyunOnlyDetailHTML = """
<html><head><title>阿里云盘测试</title></head><body>
<div class="video-cover"><img class="lazyload" data-src="https://img.example.com/ali.jpg"></div>
<div class="video-info"><h1 class="page-title">古乐风华录</h1></div>
<div class="module-list">
<a class="module-row-text copy" data-clipboard-text="https://www.alipan.com/s/shareAli?pwd=abcd" title="复制"><h4>阿里云盘线路</h4></a>
</div></body></html>
"""

final class AliyunTests: XCTestCase {
    func testAliyunShareLinkParsingAndEpisodeURLRoundTrip() {
        let links = WoggHTMLParser.parseCloudLinks(html: aliyunOnlyDetailHTML)
        XCTAssertEqual(links.count, 1)
        XCTAssertEqual(links[0].provider, "阿里云盘")
        XCTAssertEqual(links[0].shareID, "shareAli")
        XCTAssertEqual(links[0].passcode, "abcd")

        let raw = WoggEpisodeURL.makeAliyun(
            shareID: "shareAli",
            fileID: "file-1",
            driveID: "drive-1",
            fileName: "第01集 4K.mkv",
            passcode: "abcd"
        )
        let parsed = WoggEpisodeURL.parse(raw)
        XCTAssertEqual(parsed?.provider, .aliyun)
        XCTAssertEqual(parsed?.shareID, "shareAli")
        XCTAssertEqual(parsed?.fid, "file-1")
        XCTAssertEqual(parsed?.driveID, "drive-1")
        XCTAssertEqual(parsed?.fileName, "第01集 4K.mkv")
        XCTAssertEqual(parsed?.passcode, "abcd")
        XCTAssertNil(WoggEpisodeURL.parse("wogg://unknown/share/file"))
    }

    func testAliyunFetchDetailAndResolvePlayback() async throws {
        let mock = AliyunMockHTTPClient { request in
            let path = request.url?.path ?? ""
            switch path {
            case "/voddetail/85515.html":
                return (Data(aliyunOnlyDetailHTML.utf8), 200)
            case "/v2/share_link/get_share_token":
                let body = try? JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                XCTAssertEqual(body?["share_id"] as? String, "shareAli")
                XCTAssertEqual(body?["share_pwd"] as? String, "abcd")
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Canary"), AliyunClient.canaryHeader)
                XCTAssertNil(request.value(forHTTPHeaderField: "x-share-token"))
                return aliyunJSON([
                    "share_token": "ali-token",
                    "expires_in": 7200,
                    "expire_time": "2026-12-21T09:08:23.130Z"
                ])
            case "/adrive/v3/file/list":
                let body = try? JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-share-token"), "ali-token")
                XCTAssertEqual(body?["share_id"] as? String, "shareAli")
                switch body?["parent_file_id"] as? String {
                case "root":
                    return aliyunJSON([
                        "items": [[
                            "file_id": "folder-1",
                            "drive_id": "drive-1",
                            "parent_file_id": "root",
                            "name": "4K 合集",
                            "type": "folder"
                        ]],
                        "next_marker": ""
                    ])
                case "folder-1":
                    return aliyunJSON([
                        "items": [
                            [
                                "file_id": "file-1",
                                "drive_id": "drive-1",
                                "parent_file_id": "folder-1",
                                "name": "第01集.mkv",
                                "type": "file",
                                "size": 123456
                            ],
                            [
                                "file_id": "doc-1",
                                "drive_id": "drive-1",
                                "parent_file_id": "folder-1",
                                "name": "说明.txt",
                                "type": "file",
                                "size": 10
                            ]
                        ],
                        "next_marker": ""
                    ])
                default:
                    return aliyunJSON(["items": [], "next_marker": ""])
                }
            case "/adrive/v2/file/get_video_preview_play_info_by_share":
                let body = try? JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any]
                XCTAssertEqual(request.value(forHTTPHeaderField: "x-share-token"), "ali-token")
                XCTAssertEqual(body?["share_id"] as? String, "shareAli")
                XCTAssertEqual(body?["drive_id"] as? String, "drive-1")
                XCTAssertEqual(body?["file_id"] as? String, "file-1")
                XCTAssertEqual(body?["category"] as? String, "quick_video")
                XCTAssertEqual(body?["get_preview_url"] as? Bool, true)
                return aliyunJSON([
                    "video_preview_play_info": [
                        "meta": ["duration": 2720.0, "width": 1920, "height": 1080],
                        "quick_video_list": [
                            [
                                "template_id": "SD",
                                "template_width": 720,
                                "template_height": 480,
                                "status": "finished",
                                "preview_url": "https://cdn.example.com/sd.m3u8"
                            ],
                            [
                                "template_id": "FHD",
                                "template_width": 1920,
                                "template_height": 1080,
                                "status": "finished",
                                "preview_url": "https://cdn.example.com/fhd.m3u8"
                            ]
                        ],
                        "live_transcoding_task_list": []
                    ]
                ])
            default:
                XCTFail("Unexpected path: \(path)")
                return (Data("{}".utf8), 404)
            }
        }
        let wogg = WoggClient(httpClient: mock)
        let detail = try await wogg.fetchDetail(videoID: "85515")
        XCTAssertEqual(detail.playSources.count, 1)
        XCTAssertEqual(detail.playSources[0].name, "阿里云盘 · shareAli")
        XCTAssertEqual(detail.playSources[0].episodes.map(\.title), ["第01集"])
        let episode = try XCTUnwrap(detail.playSources[0].episodes.first)
        XCTAssertTrue(episode.rawURL.hasPrefix("wogg://aliyun/shareAli/file-1"))

        let resolved = try await wogg.resolvePlaybackURL(for: episode)
        XCTAssertEqual(resolved.url.absoluteString, "https://cdn.example.com/fhd.m3u8")
        XCTAssertEqual(resolved.format, .m3u8)
        XCTAssertEqual(resolved.qualityLabel, "1080P · 1920×1080 · HLS")
        XCTAssertEqual(resolved.width, 1920)
        XCTAssertEqual(resolved.height, 1080)
        XCTAssertEqual(resolved.duration, 2720)
        XCTAssertFalse(resolved.usedQuarkSession)
    }

    func testAliyunErrorMappingAndRedaction() {
        XCTAssertEqual(
            AliyunClient.mapAPIError(code: "ShareLink.Cancelled", message: ""),
            .shareUnavailable("阿里云盘分享已被分享者取消")
        )
        XCTAssertEqual(
            AliyunClient.mapAPIError(code: "ShareLink.Forbidden", message: ""),
            .shareUnavailable("阿里云盘分享被禁止访问或已失效")
        )
        XCTAssertEqual(
            AliyunClient.mapAPIError(code: "BlockException", message: "rule:TooManyRequests", httpStatus: 429),
            .rateLimited
        )
        let dummyToken = "dummy-token"
        let token = AliyunShareToken(shareToken: dummyToken, expireTime: nil, expiresIn: 7200)
        XCTAssertFalse(token.description.contains(dummyToken))
        let playback = AliyunPlaybackInfo(
            url: URL(string: "https://cdn.example.com/path.m3u8?token=secret")!,
            templateID: "FHD",
            width: 1920,
            height: 1080,
            duration: 100
        )
        XCTAssertFalse(playback.description.contains("token=secret"))
        XCTAssertEqual(playback.qualityLabel, "1080P · 1920×1080 · HLS")
    }

    func testLiveAliyunPublicSharePlayback() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_ALIYUN_TESTS"] == "1" else {
            throw XCTSkip("Aliyun live share probe runs only when MACBOX_RUN_LIVE_ALIYUN_TESTS=1")
        }
        let shareID = env["MACBOX_LIVE_ALIYUN_SHARE_ID"] ?? "RffBE6L5CC4"
        let client = AliyunClient()
        let token = try await client.getShareToken(shareID: shareID)
        print("LIVE_ALIYUN_STAGE tokenExpiresIn=\(token.expiresIn ?? -1)")
        let files = try await client.listShareFilesRecursive(shareID: shareID, shareToken: token.shareToken)
        let videos = files.filter {
            !$0.isFolder && ["mp4", "mkv", "ts", "m3u8", "mov", "avi"].contains(($0.name as NSString).pathExtension.lowercased())
        }
        let file = try XCTUnwrap(videos.first)
        print("LIVE_ALIYUN_LIST files=\(files.count) videos=\(videos.count) name=\(file.name) size=\(file.size ?? -1)")
        let preview = try await client.videoPreview(
            shareID: shareID,
            driveID: file.driveID,
            fileID: file.fileID,
            shareToken: token.shareToken
        )
        print("LIVE_ALIYUN_PREVIEW host=\(preview.url.host ?? "") template=\(preview.templateID) resolution=\(preview.width ?? 0)x\(preview.height ?? 0) quality=\(preview.qualityLabel) metaDuration=\(preview.duration ?? -1)")

        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        let session = URLSession(configuration: config)
        var playlistRequest = URLRequest(url: preview.url)
        playlistRequest.timeoutInterval = 25
        playlistRequest.setValue(AliyunClient.browserUA, forHTTPHeaderField: "User-Agent")
        playlistRequest.setValue("https://www.alipan.com/", forHTTPHeaderField: "Referer")
        let (playlistData, playlistResponse) = try await session.data(for: playlistRequest)
        let status = (playlistResponse as? HTTPURLResponse)?.statusCode ?? 0
        let playlist = String(data: playlistData, encoding: .utf8) ?? ""
        let durations = playlist.split(separator: "\n").compactMap { line -> Double? in
            guard line.hasPrefix("#EXTINF:") else { return nil }
            let value = line.dropFirst("#EXTINF:".count).split(separator: ",").first ?? ""
            return Double(value)
        }
        let playlistDuration = durations.reduce(0, +)
        let segmentLine = playlist.split(separator: "\n").first(where: { !$0.hasPrefix("#") && !$0.isEmpty }).map(String.init)
        XCTAssertEqual(status, 200)
        XCTAssertTrue(playlist.hasPrefix("#EXTM3U"))
        XCTAssertGreaterThan(playlistDuration, 0)
        let metaDuration = preview.duration ?? 0
        if metaDuration > 130 {
            // Official public-share web playback is a 2-minute preview
            // ("试看 2 分钟，保存或下载查看高清完整视频").
            XCTAssertLessThanOrEqual(playlistDuration, 130, "Public share preview should be capped near 120s")
        }
        if let segmentLine {
            // Aliyun's signed segment query contains raw `{}` from
            // `x-oss-process=if_status_eq_404{hls/ts,...}`; OSS rejects the
            // signature unless those characters are percent-encoded.
            let encodedLine = segmentLine
                .replacingOccurrences(of: "{", with: "%7B")
                .replacingOccurrences(of: "}", with: "%7D")
            let segmentURL = try XCTUnwrap(URL(string: encodedLine, relativeTo: preview.url)?.absoluteURL)
            var segmentRequest = URLRequest(url: segmentURL)
            segmentRequest.timeoutInterval = 25
            segmentRequest.setValue(AliyunClient.browserUA, forHTTPHeaderField: "User-Agent")
            segmentRequest.setValue("https://www.alipan.com/", forHTTPHeaderField: "Referer")
            segmentRequest.setValue("bytes=0-2047", forHTTPHeaderField: "Range")
            let (segmentData, segmentResponse) = try await session.data(for: segmentRequest)
            let segmentStatus = (segmentResponse as? HTTPURLResponse)?.statusCode ?? 0
            XCTAssertTrue([200, 206].contains(segmentStatus), "segment HTTP \(segmentStatus)")
            XCTAssertFalse(segmentData.isEmpty)
            print("LIVE_ALIYUN_SEGMENT status=\(segmentStatus) bytes=\(segmentData.count)")
        }
        let asset = AVURLAsset(url: preview.url)
        let playable = try await asset.load(.isPlayable)
        let avDuration = try await asset.load(.duration).seconds
        XCTAssertTrue(playable)
        XCTAssertGreaterThan(avDuration, 0)
        let item = AVPlayerItem(asset: asset)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        let readyDeadline = Date().addingTimeInterval(20)
        while item.status == .unknown && Date() < readyDeadline {
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        XCTAssertEqual(item.status, .readyToPlay, "AVPlayerItem error: \(String(describing: item.error))")
        let startTime = player.currentTime().seconds
        player.play()
        var advanced = false
        let playDeadline = Date().addingTimeInterval(12)
        while Date() < playDeadline {
            try await Task.sleep(nanoseconds: 250_000_000)
            if player.currentTime().seconds > startTime + 0.5 {
                advanced = true
                break
            }
            if item.error != nil { break }
        }
        let accessEvents = player.currentItem?.accessLog()?.events.count ?? 0
        let errorEvents = player.currentItem?.errorLog()?.events.map { $0.errorComment ?? "" }.joined(separator: "; ") ?? ""
        print("LIVE_ALIYUN_AVPLAYER status=\(item.status.rawValue) timeControl=\(player.timeControlStatus.rawValue) waited=\(player.reasonForWaitingToPlay?.rawValue ?? "") advanced=\(advanced) current=\(player.currentTime().seconds)s accessEvents=\(accessEvents) itemError=\(String(describing: item.error)) errorLog=\(errorEvents)")
        player.pause()
        XCTAssertTrue(advanced, "AVPlayer should decode ahead through the Aliyun preview playlist")
        print("LIVE_ALIYUN_PLAYBACK_RESULT quality=\(preview.qualityLabel) avDuration=\(Int(avDuration))s playlistDuration=\(Int(playlistDuration))s metaDuration=\(Int(metaDuration))s officialPreviewOnly=\(avDuration + 5 < Double(metaDuration))")
    }
}
