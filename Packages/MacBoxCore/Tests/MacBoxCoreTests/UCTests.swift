import AVFoundation
import XCTest
@testable import MacBoxCore

private final class UCAPIClientMock: HTTPClient, @unchecked Sendable {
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
        lock.lock(); _requests.append(request); lock.unlock()
        let (data, status) = try await handler(request)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json; charset=utf-8"]
        )!
        return (data, response)
    }
}

private func ucJSON(_ object: [String: Any]) -> Data {
    try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
}

private func ucQueryItems(_ request: URLRequest) -> [String: String] {
    let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
    return Dictionary(uniqueKeysWithValues: items.map { ($0.name, $0.value ?? "") })
}

private let ucSampleDetailHTML = """
<html><head><title>UC测试影片</title></head><body>
<h1 class="page-title">UC测试影片</h1>
<div class="video-cover"><img data-src="https://img.example.com/uc.jpg"></div>
<div class="video-info-items"><span class="video-info-itemtitle">导演：</span><a href="/search/1">测试导演</a></div>
<a data-clipboard-text="https://drive.uc.cn/s/ucShare123?pwd=abcd">UC网盘</a>
</body></html>
"""

final class UCTests: XCTestCase {
    func testUCShareListingRecursionAndPreviewResolution() async throws {
        let mock = UCAPIClientMock { request in
            let path = request.url?.path ?? ""
            let query = ucQueryItems(request)
            switch path {
            case "/1/clouddrive/share/sharepage/token":
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(query["pr"], "UCBrowser")
                XCTAssertEqual(query["fr"], "pc")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://drive.uc.cn")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Referer"), "https://drive.uc.cn/")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any])
                XCTAssertEqual(body["pwd_id"] as? String, "ucShare123")
                XCTAssertEqual(body["passcode"] as? String, "abcd")
                XCTAssertNil(body["support_visit_limit_private_share"])
                return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": [
                    "stoken": "uc-stoken-1", "title": "UC测试剧"
                ]]), 200)
            case "/1/clouddrive/share/sharepage/detail":
                XCTAssertEqual(query["pr"], "UCBrowser")
                XCTAssertEqual(query["fr"], "pc")
                XCTAssertEqual(query["pwd_id"], "ucShare123")
                XCTAssertEqual(query["stoken"], "uc-stoken-1")
                XCTAssertEqual(query["_size"], "50")
                switch query["pdir_fid"] ?? "" {
                case "0":
                    return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                        ["fid": "dir1", "file_name": "剧集", "dir": true, "file_type": 0, "size": 0, "format_type": "", "category": 0, "share_fid_token": ""],
                        ["fid": "readme", "file_name": "说明.txt", "dir": false, "file_type": 1, "size": 12, "format_type": "text/plain", "category": 0, "share_fid_token": "readmeToken"]
                    ]], "metadata": ["_total": 2]]), 200)
                case "dir1":
                    return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                        ["fid": "file1", "file_name": "E01.mp4", "dir": false, "size": 1000, "format_type": "video/mp4", "category": 1, "share_fid_token": "fileToken1"],
                        ["fid": "sub1", "file_name": "子目录", "dir": true, "size": 0, "format_type": "", "category": 0, "share_fid_token": ""]
                    ]], "metadata": ["_total": 2]]), 200)
                case "sub1":
                    return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                        ["fid": "file2", "file_name": "E02.mkv", "dir": false, "size": 2000, "format_type": "video/x-matroska", "category": 1, "share_fid_token": "fileToken2"]
                    ]], "metadata": ["_total": 1]]), 200)
                default:
                    return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": []]]), 200)
                }
            case "/1/clouddrive/share/sharepage/video_preview":
                XCTAssertEqual(query["pr"], "UCBrowser")
                XCTAssertEqual(query["fr"], "pc")
                XCTAssertEqual(query["pwd_id"], "ucShare123")
                XCTAssertEqual(query["stoken"], "uc-stoken-1")
                XCTAssertEqual(query["fid"], "file1")
                XCTAssertEqual(query["fid_token"], "fileToken1")
                XCTAssertEqual(query["pdir_fid"], "dir1")
                XCTAssertEqual(query["passcode"], "abcd")
                XCTAssertEqual(request.value(forHTTPHeaderField: "Origin"), "https://drive.uc.cn")
                return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": [
                    "accessable": true,
                    "right": "normal",
                    "trans_status": "success",
                    "duration": 1420,
                    "preview_url": "https://cdn.uc.example.com/poster.webp",
                    "play_info": [
                        "url": "https://cdn.uc.example.com/uc-preview.mp4",
                        "format": "mp4",
                        "width": 1440,
                        "height": 810,
                        "resoultion": "super",
                        "resolution": "SUPER",
                        "duration": 1420,
                        "size": 27277062,
                        "codec": "h264"
                    ]
                ]]), 200)
            default:
                XCTFail("Unexpected path \(path)")
                return (Data("{}".utf8), 404)
            }
        }

        let wogg = WoggClient(httpClient: mock)
        let listing = try await wogg.uc.listShareFiles(shareID: "ucShare123", passcode: "abcd")
        XCTAssertEqual(listing.provider, .uc)
        XCTAssertEqual(listing.title, "UC测试剧")
        XCTAssertEqual(listing.files.map(\.fileName), ["E01.mp4", "E02.mkv"])
        XCTAssertEqual(listing.files.map(\.relativePath), ["剧集/E01.mp4", "剧集/子目录/E02.mkv"])
        XCTAssertEqual(listing.files.map(\.parentID), ["dir1", "sub1"])
        XCTAssertTrue(listing.files.allSatisfy { $0.provider == .uc })
        XCTAssertEqual(listing.files.first?.fileToken, "fileToken1")

        let episode = CMSEpisode(
            id: 0,
            title: "E01",
            rawURL: WoggEpisodeURL.makeUC(
                shareID: "ucShare123",
                fid: "file1",
                fidToken: "fileToken1",
                pdirFID: "dir1",
                fileName: "E01.mp4",
                passcode: "abcd"
            )
        )
        let resolved = try await wogg.resolvePlaybackURL(for: episode)
        XCTAssertEqual(resolved.url.absoluteString, "https://cdn.uc.example.com/uc-preview.mp4")
        XCTAssertEqual(resolved.format, .mp4)
        XCTAssertEqual(resolved.qualityLabel, "Super · 1440×810 · H264 · MP4")
        XCTAssertEqual(resolved.width, 1440)
        XCTAssertEqual(resolved.height, 810)
        XCTAssertEqual(resolved.duration, 1420)
        XCTAssertFalse(resolved.usedQuarkSession)
        XCTAssertNil(resolved.savedFID)
    }

    func testWoggFetchDetailMapsUCLinkAndPasscode() async throws {
        let mock = UCAPIClientMock { request in
            let path = request.url?.path ?? ""
            if path == "/voddetail/70001.html" {
                return (Data(ucSampleDetailHTML.utf8), 200)
            }
            switch path {
            case "/1/clouddrive/share/sharepage/token":
                return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": [
                    "stoken": "uc-token-detail", "title": "UC测试剧"
                ]]), 200)
            case "/1/clouddrive/share/sharepage/detail":
                return (ucJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                    ["fid": "file1", "file_name": "E01.mp4", "dir": false, "size": 1000, "format_type": "video/mp4", "category": 1, "share_fid_token": "fileToken1"]
                ]], "metadata": ["_total": 1]]), 200)
            default:
                XCTFail("Unexpected path \(path)")
                return (Data("{}".utf8), 404)
            }
        }
        let wogg = WoggClient(httpClient: mock)
        let parsedLinks = WoggHTMLParser.parseCloudLinks(html: ucSampleDetailHTML)
        XCTAssertEqual(parsedLinks.first?.provider, "UC网盘")
        XCTAssertEqual(parsedLinks.first?.shareID, "ucShare123")
        XCTAssertEqual(parsedLinks.first?.passcode, "abcd")

        let detail = try await wogg.fetchDetail(videoID: "70001")
        XCTAssertEqual(detail.summary.name, "UC测试影片")
        XCTAssertEqual(detail.playSources.count, 1)
        XCTAssertEqual(detail.playSources[0].name, "UC网盘 · UC测试剧")
        XCTAssertEqual(detail.playSources[0].episodes.map(\.title), ["E01"])
        let rawURL = detail.playSources[0].episodes[0].rawURL
        XCTAssertTrue(rawURL.hasPrefix("wogg://uc/ucShare123/file1"), rawURL)
        let parsed = try XCTUnwrap(WoggEpisodeURL.parse(rawURL))
        XCTAssertEqual(parsed.provider, .uc)
        XCTAssertEqual(parsed.passcode, "abcd")
    }

    func testUCNon2xxErrorMappingAndAccessDenied() async throws {
        let notFound = UCClient(httpClient: UCAPIClientMock { _ in
            (ucJSON(["status": 404, "code": 41006, "message": "分享不存在"]), 404)
        })
        do {
            _ = try await notFound.getShareToken(shareID: "missing")
            XCTFail("Expected shareUnavailable")
        } catch let error as UCError {
            guard case .shareUnavailable(let message) = error else {
                return XCTFail("Unexpected UCError: \(error)")
            }
            XCTAssertTrue(message.contains("不存在或已失效"), message)
        }

        let passcodeNeeded = UCClient(httpClient: UCAPIClientMock { _ in
            (ucJSON(["status": 200, "code": 41008, "message": "需要提取码"]), 200)
        })
        do {
            _ = try await passcodeNeeded.getShareToken(shareID: "locked")
            XCTFail("Expected apiError")
        } catch let error as UCError {
            guard case .apiError(let code, let message) = error else {
                return XCTFail("Unexpected UCError: \(error)")
            }
            XCTAssertEqual(code, 41008)
            XCTAssertTrue(message.contains("需要提取码"), message)
        }

        let inaccessible = UCClient(httpClient: UCAPIClientMock { _ in
            (ucJSON(["status": 200, "code": 0, "message": "ok", "data": [
                "accessable": false,
                "right": "normal",
                "trans_status": "success"
            ]]), 200)
        })
        do {
            _ = try await inaccessible.videoPreview(
                shareID: "s", stoken: "st", fid: "f", fidToken: "ft"
            )
            XCTFail("Expected inaccessible error")
        } catch let error as UCError {
            XCTAssertTrue(error.localizedDescription.contains("不可访问或需要登录"), error.localizedDescription)
        }
    }

    func testUCPreviewUsesPlayInfoDurationNotSourceDuration() async throws {
        let client = UCClient(httpClient: UCAPIClientMock { _ in
            (ucJSON(["status": 200, "code": 0, "message": "ok", "data": [
                "accessable": true,
                "right": "normal",
                "trans_status": "success",
                "duration": 1420,
                "preview_url": "https://cdn.uc.example.com/poster.webp",
                "play_info": [
                    "url": "https://cdn.uc.example.com/capped-preview.mp4",
                    "format": "mov,mp4,m4a,3gp,3g2,mj2",
                    "width": 1440,
                    "height": 810,
                    "resoultion": "super",
                    "duration": 120,
                    "size": 19477894,
                    "codec": "h264"
                ]
            ]]), 200)
        })
        let playback = try await client.videoPreview(
            shareID: "s", stoken: "st", fid: "f", fidToken: "ft"
        )
        XCTAssertEqual(playback.url.absoluteString, "https://cdn.uc.example.com/capped-preview.mp4")
        XCTAssertEqual(playback.duration, 120, "play_info.duration is the actual preview duration")
        XCTAssertEqual(playback.size, 19477894)
        XCTAssertEqual(playback.format, "mov,mp4,m4a,3gp,3g2,mj2")
        XCTAssertEqual(playback.qualityLabel, "Super · 1440×810 · H264 · MP4")
    }

    func testUCEpisodeURLRoundTripAndProviderConformance() throws {
        let raw = WoggEpisodeURL.makeUC(
            shareID: "shareUC",
            fid: "fid1",
            fidToken: "token+1/value",
            pdirFID: "dir1",
            fileName: "第 01 集.mp4",
            passcode: "1234"
        )
        let parsed = try XCTUnwrap(WoggEpisodeURL.parse(raw))
        XCTAssertEqual(parsed.provider, .uc)
        XCTAssertEqual(parsed.shareID, "shareUC")
        XCTAssertEqual(parsed.fid, "fid1")
        XCTAssertEqual(parsed.fidToken, "token+1/value")
        XCTAssertEqual(parsed.pdirFID, "dir1")
        XCTAssertEqual(parsed.fileName, "第 01 集.mp4")
        XCTAssertEqual(parsed.passcode, "1234")
        XCTAssertNil(WoggEpisodeURL.parse("wogg://uc/shareUC/fid1"))

        let providers: [any CloudDriveShareProvider] = [QuarkClient(), AliyunClient(), UCClient()]
        XCTAssertEqual(Set(providers.map(\.providerKind)), Set(CloudDriveProviderKind.allCases))
    }

    func testLiveUCPublicSharePlayback() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_UC_TESTS"] == "1" else {
            throw XCTSkip("UC live share probe runs only when MACBOX_RUN_LIVE_UC_TESTS=1")
        }
        let shareID = env["MACBOX_LIVE_UC_SHARE_ID"] ?? "c7e41f79cfe24"
        let passcode = env["MACBOX_LIVE_UC_PASSCODE"] ?? ""
        let client = UCClient()
        let listing = try await client.loadShareListing(shareID: shareID, passcode: passcode)
        print("LIVE_UC_LIST title=\(listing.title) files=\(listing.files.count)")
        let preferredFID = env["MACBOX_LIVE_UC_FID"]
        let file = try XCTUnwrap(
            preferredFID.flatMap { fid in listing.files.first(where: { $0.fileID == fid }) }
                ?? listing.files.first
        )
        print("LIVE_UC_FILE name=\(file.fileName) size=\(file.size ?? -1) path=\(file.relativePath)")

        let wogg = WoggClient()
        let episode = CMSEpisode(
            id: 0,
            title: (file.fileName as NSString).deletingPathExtension,
            rawURL: WoggEpisodeURL.makeUC(
                shareID: shareID,
                fid: file.fileID,
                fidToken: file.fileToken ?? "",
                pdirFID: file.parentID,
                fileName: file.fileName,
                passcode: passcode
            )
        )
        let resolved = try await wogg.resolvePlaybackURL(for: episode)
        let metaDuration = resolved.duration ?? 0
        print("LIVE_UC_PREVIEW host=\(resolved.url.host ?? "") quality=\(resolved.qualityLabel) format=\(resolved.format.badgeText) width=\(resolved.width ?? 0)x\(resolved.height ?? 0) metaDuration=\(metaDuration)")

        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        let session = URLSession(configuration: config)
        var rangeRequest = URLRequest(url: resolved.url)
        rangeRequest.timeoutInterval = 25
        rangeRequest.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36", forHTTPHeaderField: "User-Agent")
        rangeRequest.setValue("https://drive.uc.cn/", forHTTPHeaderField: "Referer")
        rangeRequest.setValue("bytes=0-1023", forHTTPHeaderField: "Range")
        let (rangeData, rangeResponse) = try await session.data(for: rangeRequest)
        let rangeStatus = (rangeResponse as? HTTPURLResponse)?.statusCode ?? 0
        let rangeContentType = (rangeResponse as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Type") ?? ""
        let contentRange = (rangeResponse as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Range") ?? ""
        print("LIVE_UC_RANGE status=\(rangeStatus) contentType=\(rangeContentType) bytes=\(rangeData.count) contentRange=\(contentRange)")
        XCTAssertTrue([200, 206].contains(rangeStatus), "range HTTP \(rangeStatus)")
        XCTAssertFalse(rangeData.isEmpty)
        XCTAssertTrue(rangeContentType.lowercased().contains("video") || rangeContentType.lowercased().contains("octet-stream"), rangeContentType)

        let asset = AVURLAsset(url: resolved.url)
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
        let errorLog = player.currentItem?.errorLog()?.events.map { $0.errorComment ?? "" }.joined(separator: "; ") ?? ""
        print("LIVE_UC_AVPLAYER status=\(item.status.rawValue) timeControl=\(player.timeControlStatus.rawValue) advanced=\(advanced) current=\(player.currentTime().seconds)s accessEvents=\(accessEvents) itemError=\(String(describing: item.error)) errorLog=\(errorLog)")
        player.pause()
        XCTAssertTrue(advanced, "AVPlayer should decode ahead through the UC public preview")
        print("LIVE_UC_PLAYBACK_RESULT quality=\(resolved.qualityLabel) avDuration=\(Int(avDuration))s metaDuration=\(Int(metaDuration))s officialPreviewOnly=\(avDuration + 5 < Double(metaDuration))")
    }
}
