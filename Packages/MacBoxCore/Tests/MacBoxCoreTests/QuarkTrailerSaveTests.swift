import AVFoundation
import XCTest
@testable import MacBoxCore

final class QuarkTrailerSaveTests: XCTestCase {
    func testLiveQuarkTrailerSaveAndPlayback() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS"] == "1" else {
            throw XCTSkip("Quark trailer live probe runs only when MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS=1 with owner consent")
        }
        let shareID = env["MACBOX_LIVE_QUARK_TRAILER_SHARE_ID"] ?? "6db713017b37"
        let client = QuarkClient()
        let listing = try await client.listShareFiles(shareID: shareID)
        let candidates = listing.files.filter { file in
            guard !file.isDirectory else { return false }
            let lower = file.fileName.lowercased()
            let looksLikeTrailer = lower.contains("video_") || lower.contains("预告") || lower.contains("trailer")
            return looksLikeTrailer && (8_000_000...12_000_000).contains(file.size)
        }
        print("LIVE_QUARK_TRAILER_LIST title=\(listing.info.title) files=\(listing.files.count) candidates=\(candidates.map { "\($0.fileName)|\($0.size)|\($0.fid)" }.joined(separator: ","))")
        if env["MACBOX_QUARK_TRAILER_DRY_RUN"] == "1" {
            for file in listing.files where file.fileName.lowercased().hasSuffix(".mp4") || file.fileName.lowercased().contains("video_") {
                print("LIVE_QUARK_TRAILER_DRY_FILE name=\(file.fileName) size=\(file.size) fid=\(file.fid) path=\(file.relativePath)")
            }
            let auth = QuarkAuthService()
            if let credentials = auth.loadStoredCredentials() {
                print("LIVE_QUARK_TRAILER_SESSION present=true cookieNames=\(auth.sessionCookieNamesForDiagnostics().joined(separator: ","))")
                _ = credentials
            } else {
                print("LIVE_QUARK_TRAILER_SESSION present=false")
            }
            return
        }
        guard env["MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE"] == "1" else {
            throw XCTSkip("One-off save probe already ran; set MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE=1 only with new explicit save authorization")
        }

        let trailer = try XCTUnwrap(candidates.min(by: { $0.size < $1.size }), "No ~9MB trailer candidate found in share \(shareID)")
        let auth = QuarkAuthService()
        guard let credentials = auth.loadStoredCredentials() else {
            print("LIVE_QUARK_TRAILER_SESSION present=false")
            return
        }
        print("LIVE_QUARK_TRAILER_SESSION present=true cookieNames=\(auth.sessionCookieNamesForDiagnostics().joined(separator: ","))")
        print("LIVE_QUARK_TRAILER_TARGET share=\(shareID) name=\(trailer.fileName) size=\(trailer.size) fid=\(trailer.fid) pdir=\(trailer.parentFID)")

        let info = try await client.getShareToken(shareID: shareID)
        let freshToken = try await client.freshShareFileToken(
            shareID: shareID,
            stoken: info.stoken,
            fid: trailer.fid,
            pdirFID: trailer.parentFID
        )
        let taskID: String
        do {
            taskID = try await client.saveShareFile(
                shareID: shareID,
                stoken: info.stoken,
                fid: trailer.fid,
                fidToken: freshToken,
                cookie: credentials.cookie
            )
        } catch let error as QuarkError where error == .notAuthenticated {
            print("LIVE_QUARK_TRAILER_SAVE error=notAuthenticated")
            throw error
        }
        print("LIVE_QUARK_TRAILER_TASK taskID=\(taskID)")
        let state = try await client.waitForSaveTask(taskID: taskID, cookie: credentials.cookie)
        print("LIVE_QUARK_TRAILER_SAVE status=\(state.status ?? -1) finished=\(state.finished) savedCount=\(state.savedFIDs.count) savedFIDs=\(state.savedFIDs.joined(separator: ",")) message=\(state.message ?? "")")
        let savedFID = try XCTUnwrap(state.savedFIDs.first, "Save task finished without saved FID")
        let playback = try await client.playProjectVideo(fid: savedFID, cookie: credentials.cookie)
        print("LIVE_QUARK_TRAILER_PLAY host=\(playback.url.host ?? "") format=\(playback.format) resolution=\(playback.resolution ?? "") width=\(playback.width ?? 0) height=\(playback.height ?? 0) codec=\(playback.codec ?? "") quality=\(playback.qualityLabel) metaDuration=\(playback.duration ?? -1) size=\(playback.size ?? -1)")

        let asset = AVURLAsset(url: playback.url)
        let playable = try await asset.load(.isPlayable)
        let duration = try await asset.load(.duration)
        let item = AVPlayerItem(asset: asset)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        let deadline = Date().addingTimeInterval(25)
        while item.status == .unknown && Date() < deadline {
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        XCTAssertTrue(playable)
        XCTAssertEqual(item.status, AVPlayerItem.Status.readyToPlay, "AVPlayerItem error: \(String(describing: item.error))")
        let start = player.currentTime().seconds
        player.play()
        var advanced = false
        let playDeadline = Date().addingTimeInterval(12)
        while Date() < playDeadline {
            try await Task.sleep(nanoseconds: 250_000_000)
            if player.currentTime().seconds > start + 0.5 {
                advanced = true
                break
            }
            if item.error != nil { break }
        }
        let seconds = duration.seconds
        let presentation = item.presentationSize
        let errorLog = player.currentItem?.errorLog()?.events.map { $0.errorComment ?? "" }.joined(separator: "; ") ?? ""
        print("LIVE_QUARK_TRAILER_AVPLAYER playable=\(playable) status=\(item.status.rawValue) presentation=\(Int(presentation.width))x\(Int(presentation.height)) avDuration=\(seconds)s advanced=\(advanced) current=\(player.currentTime().seconds)s itemError=\(String(describing: item.error)) errorLog=\(errorLog)")
        player.pause()
        XCTAssertGreaterThan(seconds, 0)
        XCTAssertTrue(advanced, "AVPlayer should play the saved trailer")
        print("LIVE_QUARK_TRAILER_RESULT savedFID=\(savedFID) quality=\(playback.qualityLabel) width=\(playback.width ?? 0) height=\(playback.height ?? 0) codec=\(playback.codec ?? "") avDuration=\(seconds)s format=\(playback.format)")
    }
}

private final class QuarkDiagnosticHTTPClient: HTTPClient, @unchecked Sendable {
    private let base = URLSessionHTTPClient()
    private let lock = NSLock()
    private var _last: (Data, HTTPURLResponse)?

    var last: (Data, HTTPURLResponse)? {
        lock.lock(); defer { lock.unlock() }
        return _last
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let result = try await base.send(request)
        lock.lock(); _last = result; lock.unlock()
        return result
    }
}

extension QuarkTrailerSaveTests {
    func testLiveQuarkTrailerDiagnosticPlay() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS"] == "1" else {
            throw XCTSkip("Quark trailer diagnostic runs only with explicit env")
        }
        let fid = try XCTUnwrap(env["MACBOX_QUARK_TRAILER_SAVED_FID"])
        let auth = QuarkAuthService()
        let credentials = try XCTUnwrap(auth.loadStoredCredentials())
        let probe = QuarkDiagnosticHTTPClient()
        let client = QuarkClient(httpClient: probe)
        do {
            let playback = try await client.playProjectVideo(fid: fid, cookie: credentials.cookie)
            print("LIVE_QUARK_TRAILER_DIAG_PLAY ok quality=\(playback.qualityLabel) format=\(playback.format) host=\(playback.url.host ?? "")")
        } catch {
            print("LIVE_QUARK_TRAILER_DIAG_PLAY error=\(error.localizedDescription)")
        }
        if let (data, response) = probe.last {
            print("LIVE_QUARK_TRAILER_DIAG_HTTP status=\(response.statusCode) bytes=\(data.count)")
            if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let keys = object.keys.sorted().joined(separator: ",")
                let status = (object["status"] as? NSNumber)?.intValue ?? -1
                let code = (object["code"] as? NSNumber)?.intValue ?? -1
                let message = (object["message"] as? String) ?? (object["msg"] as? String) ?? ""
                print("LIVE_QUARK_TRAILER_DIAG_JSON keys=\(keys) status=\(status) code=\(code) message=\(message)")
            } else {
                print("LIVE_QUARK_TRAILER_DIAG_JSON parse=false")
            }
        }
    }
}

extension QuarkTrailerSaveTests {
    func testLiveQuarkTrailerDiagnosticOwnFile() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS"] == "1" else {
            throw XCTSkip("Quark trailer diagnostic runs only with explicit env")
        }
        let fid = try XCTUnwrap(env["MACBOX_QUARK_TRAILER_SAVED_FID"])
        let auth = QuarkAuthService()
        let credentials = try XCTUnwrap(auth.loadStoredCredentials())
        let client = QuarkClient()
        let url = URL(string: "https://drive.quark.cn/1/clouddrive/file/sort")!
        let request = try QuarkClient.makeRequest(
            url: url,
            query: QuarkClient.defaultQuery(extra: [
                "pdir_fid": "0",
                "_page": "1",
                "_size": "100",
                "_fetch_total": "1",
                "_sort": "file_type:asc,file_name:asc"
            ]),
            cookie: credentials.cookie
        )
        do {
            let (data, response) = try await URLSessionHTTPClient().send(request)
            print("LIVE_QUARK_TRAILER_OWN_LIST http=\(response.statusCode) bytes=\(data.count)")
            if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let dataObj = object["data"] as? [String: Any],
               let list = dataObj["list"] as? [[String: Any]] {
                print("LIVE_QUARK_TRAILER_OWN_LIST count=\(list.count)")
                for item in list {
                    let itemFID = (item["fid"] as? String) ?? ""
                    let name = (item["file_name"] as? String) ?? ""
                    if itemFID == fid || name.contains("video_") {
                        let size = (item["size"] as? NSNumber)?.int64Value ?? -1
                        let dir = (item["dir"] as? Bool) ?? false
                        let category = (item["category"] as? NSNumber)?.intValue ?? -1
                        let format = (item["format_type"] as? String) ?? ""
                        print("LIVE_QUARK_TRAILER_OWN_FILE fid=\(itemFID) name=\(name) size=\(size) dir=\(dir) category=\(category) format=\(format)")
                    }
                }
            } else if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                let status = (object["status"] as? NSNumber)?.intValue ?? -1
                let code = (object["code"] as? NSNumber)?.intValue ?? -1
                let message = (object["message"] as? String) ?? ""
                print("LIVE_QUARK_TRAILER_OWN_LIST json status=\(status) code=\(code) message=\(message)")
            }
        } catch {
            print("LIVE_QUARK_TRAILER_OWN_LIST error=\(error.localizedDescription)")
        }
        do {
            let download = try await client.getDownloadURL(fileID: fid, cookie: credentials.cookie)
            print("LIVE_QUARK_TRAILER_OWN_DOWNLOAD ok host=\(download.host ?? "") ext=\(download.pathExtension.lowercased())")
        } catch {
            print("LIVE_QUARK_TRAILER_OWN_DOWNLOAD error=\(error.localizedDescription)")
        }
    }
}

extension QuarkTrailerSaveTests {
    func testLiveQuarkTrailerDiagnosticDownloadPlay() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS"] == "1" else {
            throw XCTSkip("Quark trailer diagnostic runs only with explicit env")
        }
        let fid = try XCTUnwrap(env["MACBOX_QUARK_TRAILER_SAVED_FID"])
        let auth = QuarkAuthService()
        let credentials = try XCTUnwrap(auth.loadStoredCredentials())
        let client = QuarkClient()
        let download = try await client.getDownloadURL(fileID: fid, cookie: credentials.cookie)
        print("LIVE_QUARK_TRAILER_DOWNLOAD host=\(download.host ?? "")")
        var headerRequest = URLRequest(url: download)
        headerRequest.setValue("https://pan.quark.cn/", forHTTPHeaderField: "Referer")
        headerRequest.setValue(QuarkClient.desktopUA, forHTTPHeaderField: "User-Agent")
        headerRequest.setValue("bytes=0-1023", forHTTPHeaderField: "Range")
        do {
            let (data, response) = try await URLSessionHTTPClient().send(headerRequest)
            let contentType = response.value(forHTTPHeaderField: "Content-Type") ?? ""
            let contentRange = response.value(forHTTPHeaderField: "Content-Range") ?? ""
            print("LIVE_QUARK_TRAILER_DOWNLOAD_RANGE status=\(response.statusCode) contentType=\(contentType) bytes=\(data.count) contentRange=\(contentRange)")
        } catch {
            print("LIVE_QUARK_TRAILER_DOWNLOAD_RANGE error=\(error.localizedDescription)")
        }
        let asset = AVURLAsset(url: download)
        do {
            let playable = try await asset.load(.isPlayable)
            let duration = try await asset.load(.duration).seconds
            print("LIVE_QUARK_TRAILER_DOWNLOAD_ASSET playable=\(playable) duration=\(duration)")
        } catch {
            print("LIVE_QUARK_TRAILER_DOWNLOAD_ASSET error=\(error.localizedDescription)")
        }
    }
}

extension QuarkTrailerSaveTests {
    func testLiveQuarkTrailerDiagnosticDownloadAVPlayer() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS"] == "1" else {
            throw XCTSkip("Quark trailer diagnostic runs only with explicit env")
        }
        let fid = try XCTUnwrap(env["MACBOX_QUARK_TRAILER_SAVED_FID"])
        let auth = QuarkAuthService()
        let credentials = try XCTUnwrap(auth.loadStoredCredentials())
        let downloadEndpoint = URL(string: "https://drive-pc.quark.cn/1/clouddrive/file/download")!
        let request = try QuarkClient.makeRequest(
            url: downloadEndpoint,
            method: "POST",
            query: QuarkClient.defaultQuery(extra: ["pr": "ucpro", "fr": "pc"]),
            headers: ["User-Agent": QuarkClient.desktopUA],
            body: try JSONSerialization.data(withJSONObject: ["fids": [fid]]),
            cookie: credentials.cookie
        )
        let (data, response) = try await URLSessionHTTPClient().send(request)
        print("LIVE_QUARK_TRAILER_DOWNLOAD_HTTP status=\(response.statusCode) bytes=\(data.count)")
        let setCookie = response.value(forHTTPHeaderField: "Set-Cookie") ?? ""
        var cookiePairs: [String: String] = [:]
        for part in credentials.cookie.split(separator: ";") {
            let pair = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if let eq = pair.firstIndex(of: "=") {
                cookiePairs[String(pair[..<eq])] = String(pair[pair.index(after: eq)...])
            }
        }
        for item in setCookie.split(separator: ",") {
            let first = item.split(separator: ";").first.map(String.init) ?? ""
            if let eq = first.firstIndex(of: "=") {
                let name = String(first[..<eq])
                let value = String(first[first.index(after: eq)...])
                if !name.isEmpty { cookiePairs[name] = value }
            }
        }
        let mergedCookie = cookiePairs.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let payload = object["data"] as? [[String: Any]] ?? []
        let urlString = (payload.first?["download_url"] as? String) ?? ""
        let downloadURL = try XCTUnwrap(URL(string: urlString))

        var rangeRequest = URLRequest(url: downloadURL)
        rangeRequest.timeoutInterval = 25
        rangeRequest.setValue(mergedCookie, forHTTPHeaderField: "Cookie")
        rangeRequest.setValue("https://pan.quark.cn/", forHTTPHeaderField: "Referer")
        rangeRequest.setValue(QuarkClient.desktopUA, forHTTPHeaderField: "User-Agent")
        rangeRequest.setValue("bytes=0-1023", forHTTPHeaderField: "Range")
        let (rangeData, rangeResponse) = try await URLSessionHTTPClient().send(rangeRequest)
        let contentType = rangeResponse.value(forHTTPHeaderField: "Content-Type") ?? ""
        let contentRange = rangeResponse.value(forHTTPHeaderField: "Content-Range") ?? ""
        print("LIVE_QUARK_TRAILER_DOWNLOAD_RANGE status=\(rangeResponse.statusCode) contentType=\(contentType) bytes=\(rangeData.count) contentRange=\(contentRange)")

        let headers: [String: String] = [
            "Cookie": mergedCookie,
            "Referer": "https://pan.quark.cn/",
            "User-Agent": QuarkClient.desktopUA
        ]
        let asset = AVURLAsset(url: downloadURL, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
        let playable = try await asset.load(.isPlayable)
        let duration = try await asset.load(.duration).seconds
        print("LIVE_QUARK_TRAILER_DOWNLOAD_ASSET playable=\(playable) duration=\(duration)s")
        XCTAssertTrue(playable)
        XCTAssertGreaterThan(duration, 0)
        let item = AVPlayerItem(asset: asset)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        let deadline = Date().addingTimeInterval(25)
        while item.status == .unknown && Date() < deadline {
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        XCTAssertEqual(item.status, AVPlayerItem.Status.readyToPlay, "AVPlayerItem error: \(String(describing: item.error))")
        let start = player.currentTime().seconds
        player.play()
        var advanced = false
        let playDeadline = Date().addingTimeInterval(12)
        while Date() < playDeadline {
            try await Task.sleep(nanoseconds: 250_000_000)
            if player.currentTime().seconds > start + 0.5 {
                advanced = true
                break
            }
            if item.error != nil { break }
        }
        let presentation = item.presentationSize
        let errorLog = player.currentItem?.errorLog()?.events.map { $0.errorComment ?? "" }.joined(separator: "; ") ?? ""
        print("LIVE_QUARK_TRAILER_DOWNLOAD_AVPLAYER status=\(item.status.rawValue) presentation=\(Int(presentation.width))x\(Int(presentation.height)) avDuration=\(duration)s advanced=\(advanced) current=\(player.currentTime().seconds)s itemError=\(String(describing: item.error)) errorLog=\(errorLog)")
        player.pause()
        XCTAssertTrue(advanced, "AVPlayer should play official own-drive download URL")
    }
}

extension QuarkTrailerSaveTests {
    func testLiveQuarkTrailerDiagnosticPlayWithDownloadCookie() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS"] == "1" else {
            throw XCTSkip("Quark trailer diagnostic runs only with explicit env")
        }
        let fid = try XCTUnwrap(env["MACBOX_QUARK_TRAILER_SAVED_FID"])
        let auth = QuarkAuthService()
        let credentials = try XCTUnwrap(auth.loadStoredCredentials())
        let baseCookie = try XCTUnwrap(credentials.cookie)
        let downloadEndpoint = URL(string: "https://drive-pc.quark.cn/1/clouddrive/file/download")!
        let downloadRequest = try QuarkClient.makeRequest(
            url: downloadEndpoint,
            method: "POST",
            query: QuarkClient.defaultQuery(extra: ["pr": "ucpro", "fr": "pc"]),
            headers: ["User-Agent": QuarkClient.desktopUA],
            body: try JSONSerialization.data(withJSONObject: ["fids": [fid]]),
            cookie: baseCookie
        )
        let (_, downloadResponse) = try await URLSessionHTTPClient().send(downloadRequest)
        var cookiePairs: [String: String] = [:]
        for part in baseCookie.split(separator: ";") {
            let pair = part.trimmingCharacters(in: .whitespacesAndNewlines)
            if let eq = pair.firstIndex(of: "=") {
                cookiePairs[String(pair[..<eq])] = String(pair[pair.index(after: eq)...])
            }
        }
        let setCookie = downloadResponse.value(forHTTPHeaderField: "Set-Cookie") ?? ""
        for item in setCookie.split(separator: ",") {
            let first = item.split(separator: ";").first.map(String.init) ?? ""
            if let eq = first.firstIndex(of: "=") {
                let name = String(first[..<eq])
                let value = String(first[first.index(after: eq)...])
                if !name.isEmpty { cookiePairs[name] = value }
            }
        }
        let mergedCookie = cookiePairs.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
        let body: [String: Any] = [
            "fid": fid,
            "resolutions": "low,normal,high,super,2k,4k",
            "supports": "fmp4_av,m3u8,dolby_vision"
        ]
        let playRequest = try QuarkClient.makeRequest(
            url: QuarkClient().shareBaseURL.appendingPathComponent("file/v2/play/project"),
            method: "POST",
            query: QuarkClient.defaultQuery(),
            headers: ["User-Agent": QuarkClient.desktopUA],
            body: try JSONSerialization.data(withJSONObject: body),
            cookie: mergedCookie
        )
        let wrapper = QuarkDiagnosticHTTPClient()
        let (data, response) = try await wrapper.send(playRequest)
        let object = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let code = (object["code"] as? NSNumber)?.intValue
        let message = object["message"] as? String ?? ""
        let hasVideoList = ((object["data"] as? [String: Any])?["video_list"] as? [[String: Any]])?.isEmpty == false
        print("LIVE_QUARK_TRAILER_PLAY_MERGED http=\(response.statusCode) bytes=\(data.count) code=\(code ?? -1) message=\(message) hasVideoList=\(hasVideoList)")
    }
}


extension QuarkTrailerSaveTests {
    func testLiveQuarkTrailerCleanupExactFID() async throws {
        let env = ProcessInfo.processInfo.environment
        guard env["MACBOX_RUN_LIVE_QUARK_TRAILER_CLEANUP"] == "1" else {
            throw XCTSkip("Quark trailer cleanup runs only with explicit env authorization")
        }
        let targetFID = "375911c5414a4df0981aeab5e1a6fa91"
        let expectedSize: Int64 = 9_175_510
        let expectedName = "video_乐器化灵，共谱宿命乐章。首部传统..._top_0_2.mp4"
        guard let credentials = QuarkAuthService().loadStoredCredentials() else {
            XCTFail("No stored Quark session")
            return
        }
        let cookie = credentials.cookie
        let proxyString = ProcessInfo.processInfo.environment["HTTPS_PROXY"]
            ?? ProcessInfo.processInfo.environment["https_proxy"]
            ?? "http://127.0.0.1:7897"
        let proxyURL = URLComponents(string: proxyString)
        let proxyHost = proxyURL?.host ?? "127.0.0.1"
        let proxyPort = proxyURL?.port ?? 7897
        let proxyConfig = URLSessionConfiguration.ephemeral
        proxyConfig.timeoutIntervalForRequest = 20
        proxyConfig.timeoutIntervalForResource = 40
        proxyConfig.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        proxyConfig.connectionProxyDictionary = [
            "HTTPEnable": 1,
            "HTTPProxy": proxyHost,
            "HTTPPort": proxyPort,
            "HTTPSEnable": 1,
            "HTTPSProxy": proxyHost,
            "HTTPSPort": proxyPort
        ]
        let transport = URLSessionHTTPClient(session: URLSession(configuration: proxyConfig))
        let client = QuarkClient(httpClient: transport)

        func rootItems() async throws -> [[String: Any]] {
            let request = try QuarkClient.makeRequest(
                url: URL(string: "https://drive.quark.cn/1/clouddrive/file/sort")!,
                query: QuarkClient.defaultQuery(extra: [
                    "pdir_fid": "0",
                    "_page": "1",
                    "_size": "100",
                    "_fetch_total": "1",
                    "_sort": "file_type:asc,file_name:asc"
                ]),
                cookie: cookie
            )
            let (data, response) = try await transport.send(request)
            print("CLEANUP_ROOT_HTTP status=\(response.statusCode) bytes=\(data.count)")
            guard response.statusCode == 200 else { throw NSError(domain: "Cleanup", code: response.statusCode) }
            let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
            let dataObj = object["data"] as? [String: Any] ?? [:]
            return (dataObj["list"] as? [[String: Any]]) ?? []
        }

        func recycleRecords() async throws -> [QuarkRecycleRecord] {
            var all: [QuarkRecycleRecord] = []
            for page in 1...5 {
                let pageRecords = try await client.recycleList(cookie: cookie, page: page, size: 100)
                all.append(contentsOf: pageRecords)
                if pageRecords.isEmpty { break }
            }
            return all
        }

        let rootBefore = try await rootItems()
        let rootMatches = rootBefore.filter { ($0["fid"] as? String) == targetFID }
        guard rootMatches.count == 1, let item = rootMatches.first else {
            XCTFail("Target FID not uniquely present in root before cleanup (matches=\(rootMatches.count))")
            return
        }
        let size = (item["size"] as? NSNumber)?.int64Value ?? -1
        let name = (item["file_name"] as? String) ?? ""
        let isDir = (item["dir"] as? Bool) ?? false
        print("CLEANUP_ROOT_BEFORE found=\(rootMatches.count == 1) fid=\(targetFID) size=\(size) name=\(name) dir=\(isDir)")
        XCTAssertEqual(size, expectedSize)
        XCTAssertEqual(name, expectedName)
        XCTAssertFalse(isDir)

        let recycleBefore = try await recycleRecords()
        let preMatch = recycleBefore.filter { $0.fid == targetFID }
        print("CLEANUP_RECYCLE_BEFORE count=\(recycleBefore.count) targetPresent=\(!preMatch.isEmpty)")
        guard preMatch.isEmpty else {
            XCTFail("Target already exists in recycle before delete; aborting without changes")
            return
        }

        let taskID = try await client.deleteFiles(fids: [targetFID], cookie: cookie)
        print("CLEANUP_DELETE_TASK taskID=\(taskID ?? "") present=\(taskID != nil)")
        if let taskID, !taskID.isEmpty {
            let state = try await client.waitForSaveTask(taskID: taskID, cookie: cookie)
            print("CLEANUP_DELETE_DONE status=\(state.status ?? -1) finished=\(state.finished) message=\(state.message ?? "")")
        }

        var matches: [QuarkRecycleRecord] = []
        for _ in 0..<12 {
            matches = try await recycleRecords().filter { $0.fid == targetFID }
            if !matches.isEmpty { break }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        print("CLEANUP_RECYCLE_AFTER_DELETE count=\(matches.count) fid=\(targetFID) name=\(matches.first?.fileName ?? "")")
        guard !matches.isEmpty else {
            XCTFail("Target FID not found in recycle after delete")
            return
        }
        let recordIDs = Array(Set(matches.map(\.recordID))).sorted()
        try await client.recycleRemove(recordIDs: recordIDs, cookie: cookie)
        print("CLEANUP_RECYCLE_REMOVED recordCount=\(recordIDs.count) fid=\(targetFID)")

        let rootAfter = try await rootItems()
        let rootAfterMatches = rootAfter.filter { ($0["fid"] as? String) == targetFID }
        print("CLEANUP_ROOT_AFTER targetPresent=\(!rootAfterMatches.isEmpty)")
        XCTAssertTrue(rootAfterMatches.isEmpty)

        var recycleAfter: [QuarkRecycleRecord] = []
        for _ in 0..<8 {
            recycleAfter = try await recycleRecords().filter { $0.fid == targetFID }
            if recycleAfter.isEmpty { break }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        print("CLEANUP_RECYCLE_AFTER_REMOVE targetPresent=\(!recycleAfter.isEmpty)")
        XCTAssertTrue(recycleAfter.isEmpty)
        print("CLEANUP_RESULT fid=\(targetFID) rootPresent=false recyclePresent=false")
    }
}
