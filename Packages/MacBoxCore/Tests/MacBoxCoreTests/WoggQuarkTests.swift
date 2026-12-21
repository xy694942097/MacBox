import AVFoundation
import XCTest
@testable import MacBoxCore

private final class RecordingHTTPClient: HTTPClient, @unchecked Sendable {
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

private let sampleSearchHTML = """
<html><head><title>搜索结果古乐风华录-玩偶哥哥共享站 维护中...</title></head><body>
<div class="search-stat"><h1>古乐风华录</h1><h2>搜索"古乐风华录" ，找到 <strong class="mac_total"></strong>部影视作品</h2></div>
<div class="module-items">
<div class="module-search-item"><div class="video-cover"><div class="module-item-cover"><div class="module-item-pic"><img class="lazyload" data-src="https://img.example.com/a.jpg?x=1&amp;y=2" src="placeholder.jpg" alt="古乐风华录"></div></div></div><div class="video-info"><div class="video-info-header"><a class="video-serial" href="/voddetail/136397.html" title="古乐风华录">完结</a><h3><a href="/voddetail/136397.html" title="古乐风华录">古乐风华录</a></h3><div class="video-info-aux"><a href="/vodtype/2.html" title="玩偶剧集" class="tag-link">玩偶剧集</a><div class="tag-link"><a href="/vodsearch/-------------2026.html">2026</a></div></div></div></div></div>
<div class="module-search-item"><div class="video-cover"><div class="module-item-cover"><div class="module-item-pic"><img class="lazyload" data-src="https://img.example.com/b.jpg" alt="4K影片"></div></div></div><div class="video-info"><div class="video-info-header"><a class="video-serial" href="/voddetail/84040.html">4K</a><h3><a href="/voddetail/84040.html" title="4K影片">4K影片</a></h3></div></div></div>
</div></body></html>
"""

private let sampleDetailHTML = """
<html><head><title>古乐风华录剧情介绍--玩偶哥哥共享站 维护中...</title></head><body>
<div class="video-cover"><div class="module-item-cover"><div class="module-item-pic"><img class="lazyload" alt="古乐风华录" data-src="https://img.example.com/detail.jpg?a=1&amp;b=2" src="placeholder.jpg"></div></div></div>
<div class="video-info"><div class="video-info-header"><h1 class="page-title">古乐风华录</h1><div class="video-info-aux"><a href="/vodtype/2.html" title="玩偶剧集" class="tag-link">玩偶剧集</a><a class="tag-link" href="/vodshow/2-----------2026.html">2026</a><a class="tag-link" href="/vodshow/2-中国大陆----------.html">中国大陆</a></div></div>
<div class="video-info-main"><div class="video-info-items"><span class="video-info-itemtitle">导演：</span><div class="video-info-item video-info-actor"><a href="#">赵一龙</a></div></div><div class="video-info-items"><span class="video-info-itemtitle">主演：</span><div class="video-info-item video-info-actor"><a href="#">李一桐</a><a href="#">陈鑫海</a></div></div><div class="video-info-items"><span class="video-info-itemtitle">年代：</span><div class="video-info-item"><a href="/vodsearch/-------------2026.html">2026</a></div></div><div class="video-info-items"><span class="video-info-itemtitle">集数：</span><div class="video-info-item">完结</div></div><div class="video-info-items"><span class="video-info-itemtitle">剧情：</span><div class="video-info-item video-info-content"><p class="sqjj_a">一段关于古乐器的故事。<span class="sq_jj red">[收起部分]</span></p></div></div></div></div>
<div class="module-list module-player-list sort-list module-downlist selected">
<a class="module-row-text copy" data-clipboard-text="https://pan.quark.cn/s/shareAAA" title="复制"><h4>古乐风华录 - 玩偶哥哥</h4></a>
<a class="module-row-text copy" data-clipboard-text="https://pan.baidu.com/s/1baidu?pwd=wogg" title="复制"><h4>古乐风华录 - 玩偶哥哥</h4></a>
<a class="module-row-text copy" data-clipboard-text="https://pan.quark.cn/s/shareAAA" title="duplicate"><h4>duplicate</h4></a>
</div></body></html>
"""

private func quarkJSON(_ object: Any, status: Int = 200) -> (Data, Int) {
    let data = try! JSONSerialization.data(withJSONObject: object)
    return (data, status)
}


private final class HeaderRecordingHTTPClient: HTTPClient, @unchecked Sendable {
    typealias Handler = (URLRequest) async throws -> (Data, Int, [String: String])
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
        let (data, status, headers) = try await handler(request)
        var fields = headers
        if fields["Content-Type"] == nil { fields["Content-Type"] = "application/json; charset=utf-8" }
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: fields
        )!
        return (data, response)
    }
}

final class WoggQuarkTests: XCTestCase {
    func testClassifierRecognizesWoggGuardAndKeepsOtherCspUnsupported() {
        let wogg = SiteClassifier.classify(key: "玩偶", type: "3", api: "csp_WoGGGuard", jar: nil)
        XCTAssertEqual(wogg, .woggCloud(baseURL: URL(string: "https://www.wogg.net")!))
        XCTAssertTrue(wogg.isSupported)
        let other = SiteClassifier.classify(key: "xb", type: "3", api: "csp_XBPQ", jar: nil)
        XCTAssertFalse(other.isSupported)
        XCTAssertEqual(other.unsupportedReason?.kind, .cspSpider)
    }

    func testWoggSearchParserExtractsItems() {
        let base = URL(string: "https://www.wogg.net")!
        let items = WoggHTMLParser.parseSearch(html: sampleSearchHTML, baseURL: base)
        XCTAssertEqual(items.count, 2)
        XCTAssertEqual(items[0].id, "136397")
        XCTAssertEqual(items[0].name, "古乐风华录")
        XCTAssertEqual(items[0].posterURL?.absoluteString, "https://img.example.com/a.jpg?x=1&y=2")
        XCTAssertEqual(items[0].remarks, "完结")
        XCTAssertEqual(items[0].year, "2026")
        XCTAssertEqual(items[0].typeName, "玩偶剧集")
        XCTAssertEqual(items[1].id, "84040")
    }

    func testWoggDetailParserExtractsMetadataAndCloudLinks() throws {
        let detail = try WoggHTMLParser.parseDetail(html: sampleDetailHTML, baseURL: URL(string: "https://www.wogg.net")!, videoID: "136397")
        XCTAssertEqual(detail.summary.name, "古乐风华录")
        XCTAssertEqual(detail.summary.posterURL?.absoluteString, "https://img.example.com/detail.jpg?a=1&b=2")
        XCTAssertEqual(detail.summary.year, "2026")
        XCTAssertEqual(detail.summary.typeName, "玩偶剧集")
        XCTAssertEqual(detail.summary.remarks, "完结")
        XCTAssertEqual(detail.area, "中国大陆")
        XCTAssertEqual(detail.director, "赵一龙")
        XCTAssertEqual(detail.actors, "李一桐 / 陈鑫海")
        XCTAssertEqual(detail.content, "一段关于古乐器的故事。")
        guard detail.cloudLinks.count == 2 else {
            XCTFail("Expected 2 links, got \(detail.cloudLinks)")
            return
        }
        XCTAssertEqual(detail.cloudLinks[0].provider, "夸克网盘")
        XCTAssertEqual(detail.cloudLinks[0].shareID, "shareAAA")
        XCTAssertEqual(detail.cloudLinks[1].provider, "百度网盘")
        XCTAssertEqual(detail.cloudLinks[1].passcode, "wogg")
    }

    func testWoggEpisodeURLRoundTrip() {
        let raw = WoggEpisodeURL.make(shareID: "abc123", fid: "fid1", fidToken: "tok+/=", pdirFID: "pdir1", fileName: "第01集.mp4")
        let parsed = WoggEpisodeURL.parse(raw)
        XCTAssertEqual(parsed?.shareID, "abc123")
        XCTAssertEqual(parsed?.fid, "fid1")
        XCTAssertEqual(parsed?.fidToken, "tok+/=")
        XCTAssertEqual(parsed?.pdirFID, "pdir1")
        XCTAssertEqual(parsed?.fileName, "第01集.mp4")
        XCTAssertNil(WoggEpisodeURL.parse("https://example.com/a.mp4"))
    }

    func testWoggSearchUsesExpectedEndpointAndHeaders() async throws {
        let mock = RecordingHTTPClient { request in
            XCTAssertEqual(request.url?.path, "/vodsearch/-------------.html")
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            XCTAssertEqual(items.first(where: { $0.name == "wd" })?.value, "古乐风华录")
            XCTAssertTrue(request.value(forHTTPHeaderField: "User-Agent")?.contains("Chrome") ?? false)
            return (Data(sampleSearchHTML.utf8), 200)
        }
        let client = WoggClient(httpClient: mock)
        let page = try await client.search(keyword: " 古乐风华录 ")
        XCTAssertEqual(page.items.map(\.id), ["136397", "84040"])
        XCTAssertEqual(mock.requests.count, 1)
    }

    func testWoggEmptySearchPageIsReturnedAsEmptyNotError() async throws {
        let html = "<html><head><title>搜索结果玩偶哥哥4K-玩偶哥哥共享站</title></head><body><div class=\"search-stat\"><h1>玩偶哥哥4K</h1></div></body></html>"
        let mock = RecordingHTTPClient { _ in (Data(html.utf8), 200) }
        let client = WoggClient(httpClient: mock)
        let page = try await client.search(keyword: "玩偶哥哥4K")
        XCTAssertTrue(page.items.isEmpty)
    }

    func testQuarkShareListingRecursionAndPreviewResolution() async throws {
        let mock = RecordingHTTPClient { request in
            let path = request.url?.path ?? ""
            switch path {
            case "/1/clouddrive/share/sharepage/token":
                return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["stoken": "stoken-test", "title": "G-古乐"]])
            case "/1/clouddrive/share/sharepage/detail":
                let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
                let pdir = items.first(where: { $0.name == "pdir_fid" })?.value
                if pdir == "0" {
                    return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                        ["fid": "root1", "file_name": "G-古乐", "dir": true, "share_fid_token": "dirToken"]
                    ]], "metadata": ["_total": 1]])
                }
                if pdir == "root1" {
                    return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                        ["fid": "sub1", "file_name": "4K SDR", "dir": true, "share_fid_token": "subToken"],
                        ["fid": "file1", "file_name": "E01.mp4", "dir": false, "size": 1000, "format_type": "video/mp4", "category": 1, "share_fid_token": "fileToken1"]
                    ]], "metadata": ["_total": 2]])
                }
                if pdir == "sub1" {
                    return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                        ["fid": "file2", "file_name": "E02.mkv", "dir": false, "size": 2000, "format_type": "video/x-matroska", "category": 1, "share_fid_token": "fileToken2"],
                        ["fid": "doc1", "file_name": "说明.txt", "dir": false, "size": 12, "format_type": "text/plain", "category": 0, "share_fid_token": "docToken"]
                    ]], "metadata": ["_total": 2]])
                }
                return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": []]])
            case "/1/clouddrive/share/sharepage/video_preview":
                let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
                XCTAssertEqual(items.first(where: { $0.name == "fid" })?.value, "file1")
                XCTAssertEqual(items.first(where: { $0.name == "fid_token" })?.value, "fileToken1")
                return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": [
                    "accessable": true,
                    "right": "normal",
                    "trans_status": "success",
                    "play_info": [
                        "url": "https://cdn.example.com/preview.m3u8",
                        "format": "m3u8",
                        "width": 1440,
                        "height": 600,
                        "resoultion": "super",
                        "duration": 45,
                        "codec": "h264"
                    ]
                ]])
            default:
                XCTFail("Unexpected path: \(path)")
                return (Data("{}".utf8), 404)
            }
        }
        let wogg = WoggClient(httpClient: mock)
        let listing = try await wogg.quark.listShareFiles(shareID: "shareAAA")
        XCTAssertEqual(listing.info.title, "G-古乐")
        XCTAssertEqual(listing.files.map(\.fileName), ["E01.mp4", "E02.mkv"], "paths=\(listing.files.map(\.relativePath))")
        XCTAssertEqual(listing.files.map(\.parentFID), ["root1", "sub1"])

        let episode = CMSEpisode(id: 0, title: "E01", rawURL: WoggEpisodeURL.make(
            shareID: "shareAAA", fid: "file1", fidToken: "fileToken1", pdirFID: "root1", fileName: "E01.mp4"
        ))
        let resolved = try await wogg.resolvePlaybackURL(for: episode)
        XCTAssertEqual(resolved.url.absoluteString, "https://cdn.example.com/preview.m3u8")
        XCTAssertEqual(resolved.format, .m3u8)
        XCTAssertEqual(resolved.qualityLabel, "Super · 1440×600 · H264 · HLS")
        XCTAssertEqual(resolved.width, 1440)
        XCTAssertEqual(resolved.height, 600)
        XCTAssertFalse(resolved.usedQuarkSession)
    }

    func testWoggFetchDetailMapsQuarkOnlySourcesAndEpisodes() async throws {
        let mock = RecordingHTTPClient { request in
            let path = request.url?.path ?? ""
            if path == "/voddetail/136397.html" {
                let html = sampleDetailHTML.replacingOccurrences(of: "https://pan.quark.cn/s/shareAAA", with: "https://pan.quark.cn/s/shareAAA")
                return (Data(html.utf8), 200)
            }
            switch path {
            case "/1/clouddrive/share/sharepage/token":
                return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["stoken": "stoken-test", "title": "G-古乐"]])
            case "/1/clouddrive/share/sharepage/detail":
                return quarkJSON(["status": 200, "code": 0, "message": "ok", "data": ["list": [
                    ["fid": "file1", "file_name": "E01.mp4", "dir": false, "size": 1000, "format_type": "video/mp4", "category": 1, "share_fid_token": "fileToken1"]
                ]], "metadata": ["_total": 1]])
            default:
                XCTFail("Unexpected path \(path)")
                return (Data("{}".utf8), 404)
            }
        }
        let wogg = WoggClient(httpClient: mock)
        let detail = try await wogg.fetchDetail(videoID: "136397")
        XCTAssertEqual(detail.summary.name, "古乐风华录")
        XCTAssertEqual(detail.playSources.count, 1)
        XCTAssertEqual(detail.playSources[0].name, "夸克网盘 · G-古乐")
        XCTAssertEqual(detail.playSources[0].episodes.map(\.title), ["E01"])
        XCTAssertTrue(detail.playSources[0].episodes[0].rawURL.hasPrefix("wogg://quark/shareAAA/file1"))
    }

    func testQuarkStrictlyPercentEncodesTokenValues() throws {
        let encoded = QueryEncoding.value("a+b/c=d e")
        XCTAssertFalse(encoded.contains("+"))
        XCTAssertFalse(encoded.contains("/"))
        XCTAssertFalse(encoded.contains("="))
        XCTAssertFalse(encoded.contains(" "))
        let url = try XCTUnwrap(QueryEncoding.url(
            base: URL(string: "https://drive.quark.cn/1/clouddrive/share/sharepage/detail")!,
            items: [("stoken", "a+b/c=d e"), ("pwd_id", "share+1")]
        ))
        let absolute = url.absoluteString
        XCTAssertTrue(absolute.contains("stoken=\(encoded)"), absolute)
        XCTAssertTrue(absolute.contains("pwd_id=share%2B1"), absolute)
    }

    func testQuarkSaveTaskAndPlayProjectProtocol() async throws {
        let client = QuarkClient(httpClient: RecordingHTTPClient { request in
            let path = request.url?.path ?? ""
            if path.hasSuffix("/share/sharepage/save") {
                return quarkJSON(["status": 200, "code": 0, "data": ["task_id": "task-1"]])
            }
            if path.hasSuffix("/task") {
                let taskID = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "task_id" })?.value ?? "task-1"
                return quarkJSON([
                    "status": 200, "code": 0,
                    "data": ["task_id": taskID, "status": 2, "save_as": ["save_as_top_fids": ["own-fid"]]]
                ])
            }
            if path.hasSuffix("/file/delete") {
                return quarkJSON(["status": 200, "code": 0, "data": ["task_id": "delete-task"]])
            }
            if path.hasSuffix("/file/recycle/list") {
                return quarkJSON(["status": 200, "code": 0, "data": ["list": [["record_id": "rec-1", "fid": "own-fid", "file_name": "40.mkv"]]]])
            }
            if path.hasSuffix("/file/recycle/remove") {
                return quarkJSON(["status": 200, "code": 0, "data": [:]])
            }
            if path.hasSuffix("/file/v2/play/project") {
                return quarkJSON([
                    "status": 200, "code": 0,
                    "data": ["video_list": [
                        ["resolution": "low", "video_info": ["url": "https://cdn.example/low.m3u8", "format": "m3u8", "width": 640, "height": 360]],
                        ["resolution": "4k", "video_info": ["url": "https://cdn.example/4k.m3u8", "format": "m3u8", "width": 3840, "height": 2160, "codec": "H265"]]
                    ]]
                ])
            }
            return quarkJSON(["status": 200, "code": 0, "data": [:]])
        })
        let taskID = try await client.saveShareFile(
            shareID: "shareID", stoken: "st+1", fid: "share-fid", fidToken: "fid+token",
            cookie: "session=probe", toPdirFID: "0"
        )
        XCTAssertEqual(taskID, "task-1")
        let state = try await client.waitForSaveTask(taskID: taskID, cookie: "session=probe", pollIntervalNanoseconds: 1, maxAttempts: 2)
        XCTAssertTrue(state.finished)
        XCTAssertEqual(state.savedFIDs, ["own-fid"])
        let playback = try await client.playProjectVideo(fid: "own-fid", cookie: "session=probe")
        XCTAssertEqual(playback.resolution, "4k")
        XCTAssertEqual(playback.width, 3840)
        XCTAssertEqual(playback.height, 2160)
        XCTAssertTrue(playback.qualityLabel.contains("4K"))

        let recording = client.httpClient as! RecordingHTTPClient
        let saveRequest = try XCTUnwrap(recording.requests.first(where: { $0.url?.path.hasSuffix("/share/sharepage/save") == true }))
        XCTAssertEqual(saveRequest.value(forHTTPHeaderField: "Cookie"), "session=probe")
        let saveBody = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(saveRequest.httpBody)) as? [String: Any])
        XCTAssertEqual(saveBody["fid_list"] as? [String], ["share-fid"])
        XCTAssertEqual(saveBody["fid_token_list"] as? [String], ["fid+token"])
        XCTAssertEqual(saveBody["pwd_id"] as? String, "shareID")
        XCTAssertEqual(saveBody["scene"] as? String, "link")
        let playRequest = try XCTUnwrap(recording.requests.first(where: { $0.url?.path.hasSuffix("/file/v2/play/project") == true }))
        let playBody = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(playRequest.httpBody)) as? [String: Any])
        XCTAssertEqual(playBody["fid"] as? String, "own-fid")
        XCTAssertEqual(playBody["supports"] as? String, "fmp4_av,m3u8,dolby_vision")

        let removed = try await client.cleanupSavedFile(
            fid: "own-fid", cookie: "session=probe", pollIntervalNanoseconds: 1, maxAttempts: 2
        )
        XCTAssertEqual(removed, 1)
        let deleteRequest = try XCTUnwrap(recording.requests.first(where: { $0.url?.path.hasSuffix("/file/delete") == true }))
        let deleteBody = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(deleteRequest.httpBody)) as? [String: Any])
        XCTAssertEqual(deleteBody["action_type"] as? Int, 2)
        XCTAssertEqual(deleteBody["filelist"] as? [String], ["own-fid"])
        let removeRequest = try XCTUnwrap(recording.requests.first(where: { $0.url?.path.hasSuffix("/file/recycle/remove") == true }))
        let removeBody = try XCTUnwrap(JSONSerialization.jsonObject(with: try XCTUnwrap(removeRequest.httpBody)) as? [String: Any])
        XCTAssertEqual(removeBody["select_mode"] as? Int, 2)
        XCTAssertEqual(removeBody["record_list"] as? [String], ["rec-1"])
    }


    func testQuarkOfficialQRLoginPrimesCSRFExchangesAndValidatesSession() async throws {
        let store = InMemoryQuarkCredentialStore()
        let client = HeaderRecordingHTTPClient { request in
            let url = request.url!
            let host = url.host ?? ""
            let path = url.path
            if host == "pan.quark.cn", path == "/" {
                XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
                return (Data("<html>home</html>".utf8), 200, ["Set-Cookie": "ctoken=csrf-1; Path=/; Secure"])
            }
            if host == "uop.quark.cn", path.hasSuffix("getTokenForQrcodeLogin") {
                XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
                let body = #"{"status":2000000,"data":{"members":{"token":"qr-token"}}}"#
                return (Data(body.utf8), 200, ["Set-Cookie": "_UP_s=cas-session; Domain=.quark.cn; Path=/; Secure"])
            }
            if host == "uop.quark.cn", path.hasSuffix("getServiceTicketByQrcodeToken") {
                let cookie = request.value(forHTTPHeaderField: "Cookie") ?? ""
                XCTAssertTrue(cookie.contains("_UP_s=cas-session"))
                XCTAssertFalse(cookie.contains("ctoken"))
                let body = #"{"status":2000000,"data":{"members":{"service_ticket":"ST-1"}}}"#
                return (Data(body.utf8), 200, [:])
            }
            if host == "pan.quark.cn", path == "/account/info" {
                XCTAssertEqual(url.query?.contains("st=ST-1") == true, true)
                XCTAssertEqual(url.query?.contains("lw=scan") == true, true)
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-CSRF-Token"), "csrf-1")
                let cookie = request.value(forHTTPHeaderField: "Cookie") ?? ""
                XCTAssertTrue(cookie.contains("ctoken=csrf-1"))
                XCTAssertTrue(cookie.contains("_UP_s=cas-session"))
                let body = #"{"success":true}"#
                let setCookie = "__pus=p1; Domain=pan.quark.cn; Path=/; Secure; HttpOnly, __uid=u1; Domain=.quark.cn; Path=/; Secure, __puus=; Max-Age=0; Path=/; Secure"
                return (Data(body.utf8), 200, ["Set-Cookie": setCookie])
            }
            if host == "drive.quark.cn", path == "/1/clouddrive/config" {
                let cookie = request.value(forHTTPHeaderField: "Cookie") ?? ""
                XCTAssertTrue(cookie.contains("__pus=p1"))
                XCTAssertTrue(cookie.contains("__uid=u1"))
                XCTAssertFalse(cookie.contains("_UP_s"))
                XCTAssertFalse(cookie.contains("ctoken"))
                let body = #"{"status":200,"code":0,"data":{}}"#
                return (Data(body.utf8), 200, ["Set-Cookie": "__puus=p2; Path=/; Secure; HttpOnly"])
            }
            if host == "drive.quark.cn", path == "/1/clouddrive/file/sort" {
                XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "__pus=p1; __puus=p2; __uid=u1")
                let body = #"{"status":200,"code":0,"data":{"list":[{"fid":"root-1"}]}}"#
                return (Data(body.utf8), 200, [:])
            }
            XCTFail("Unexpected request: \(host)\(path)")
            return (Data(), 500, [:])
        }
        let auth = QuarkAuthService(credentialStore: store, httpClient: client)
        let qr = try await auth.createQRCode()
        XCTAssertEqual(qr.loginURL.host, "su.quark.cn")
        let pollResult = try await auth.pollQRCode(token: qr.token)
        guard case .authorized(let ticket) = pollResult else {
            XCTFail("Expected authorized poll result")
            return
        }
        let credentials = try await auth.exchange(serviceTicket: ticket)
        XCTAssertEqual(credentials.cookie, "__pus=p1; __puus=p2; __uid=u1")
        XCTAssertEqual(auth.loadStoredCredentials()?.cookie, "__pus=p1; __puus=p2; __uid=u1")
        XCTAssertTrue(credentials.description.contains("redacted"))
        XCTAssertFalse(credentials.description.contains("p2"))
    }

    func testQuarkQRLoginCompletesPuusViaWebListAndHandlesMissingPus() async throws {
        for mode in ["webList", "missingPus"] {
            let store = InMemoryQuarkCredentialStore()
            let client = HeaderRecordingHTTPClient { request in
                let url = request.url!
                let host = url.host ?? ""
                let path = url.path
                if host == "pan.quark.cn", path == "/" {
                    return (Data("<html>".utf8), 200, ["Set-Cookie": "ctoken=c1; Path=/"])
                }
                if host == "uop.quark.cn", path.hasSuffix("getTokenForQrcodeLogin") {
                    return (Data(#"{"status":2000000,"data":{"members":{"token":"t"}}}"#.utf8), 200, [:])
                }
                if host == "uop.quark.cn", path.hasSuffix("getServiceTicketByQrcodeToken") {
                    return (Data(#"{"status":2000000,"data":{"members":{"service_ticket":"ST-2"}}}"#.utf8), 200, [:])
                }
                if host == "pan.quark.cn", path == "/account/info" {
                    if mode == "missingPus" {
                        return (Data(#"{"success":true}"#.utf8), 200, [:])
                    }
                    return (Data(#"{"success":true}"#.utf8), 200, ["Set-Cookie": "__pus=p; Domain=pan.quark.cn; Path=/; Secure; HttpOnly"])
                }
                if host == "drive.quark.cn", path == "/1/clouddrive/config" {
                    return (Data(#"{"status":200,"code":0}"#.utf8), 200, [:])
                }
                if host == "drive-pc.quark.cn", path == "/1/clouddrive/file/sort" {
                    return (Data(#"{"status":200,"code":0}"#.utf8), 200, ["Set-Cookie": "__puus=u; Path=/; Secure; HttpOnly"])
                }
                if host == "drive.quark.cn", path == "/1/clouddrive/file/sort" {
                    XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "__pus=p; __puus=u")
                    return (Data(#"{"status":200,"code":0,"data":{"list":[]}}"#.utf8), 200, [:])
                }
                XCTFail("Unexpected request: \(host)\(path)")
                return (Data(), 500, [:])
            }
            let auth = QuarkAuthService(credentialStore: store, httpClient: client)
            _ = try await auth.createQRCode()
            _ = try await auth.pollQRCode(token: "t")
            if mode == "missingPus" {
                do {
                    _ = try await auth.exchange(serviceTicket: "ST-2")
                    XCTFail("Expected missing cookie error")
                } catch {
                    XCTAssertTrue(error.localizedDescription.contains("没有返回登录 Cookie"), error.localizedDescription)
                }
                XCTAssertNil(try? store.loadCookieData())
            } else {
                let credentials = try await auth.exchange(serviceTicket: "ST-2")
                XCTAssertEqual(credentials.cookie, "__pus=p; __puus=u")
            }
        }
    }

    func testQuarkQRPollParsingAndLoginURL() {
        XCTAssertEqual(QuarkAuthService.parsePollResponse(["status": 5_000_4001, "message": "waiting"]), .waiting)
        XCTAssertEqual(QuarkAuthService.parsePollResponse([
            "status": 2_000_000, "message": "ok",
            "data": ["members": ["service_ticket": "ticket123"]]
        ]), .authorized(serviceTicket: "ticket123"))
        if case .expired = QuarkAuthService.parsePollResponse(["status": 5_000_4002, "message": "qr expired"]) {
        } else {
            XCTFail("Expected expired")
        }
        let url = QuarkAuthService.buildLoginURL(token: "token abc")
        let components = URLComponents(url: url!, resolvingAgainstBaseURL: false)
        XCTAssertEqual(components?.host, "su.quark.cn")
        XCTAssertEqual(components?.queryItems?.first(where: { $0.name == "token" })?.value, "token abc")
        XCTAssertEqual(components?.queryItems?.first(where: { $0.name == "client_id" })?.value, "532")
    }

    func testCredentialStoreRedactsDescription() throws {
        let store = InMemoryQuarkCredentialStore()
        let service = QuarkAuthService(credentialStore: store)
        let credentials = QuarkCredentials(cookie: "__pus=secret-value; __uid=1")
        try service.saveCredentials(credentials)
        let loaded = service.loadStoredCredentials()
        XCTAssertEqual(loaded?.cookie, credentials.cookie)
        XCTAssertFalse(credentials.description.contains("secret-value"))
        try service.clearStoredCredentials()
        XCTAssertNil(service.loadStoredCredentials())
    }

    func testLiveWoggQuarkProbe() async throws {
        guard ProcessInfo.processInfo.environment["MACBOX_RUN_LIVE_WOGG_TESTS"] == "1" else {
            throw XCTSkip("Live network probe runs only when MACBOX_RUN_LIVE_WOGG_TESTS=1")
        }
        let wogg = WoggClient()

        let literal = try await wogg.search(keyword: "玩偶哥哥4K")
        XCTAssertTrue(literal.items.isEmpty, "Site name itself is not a video title on wogg.net; expected zero results")

        let search: CMSPage
        do {
            search = try await wogg.search(keyword: "古乐风华录")
        } catch {
            XCTFail("wogg search failed: \(error)")
            return
        }
        XCTAssertFalse(search.items.isEmpty, "Expected real Wogg search results")
        let summary = try XCTUnwrap(search.items.first(where: { $0.name.contains("古乐风华录") }) ?? search.items.first)
        print("LIVE_WOGG_STAGE search id=\(summary.id) count=\(search.items.count)")
        let detail: CMSVideoDetail
        do {
            detail = try await wogg.fetchDetail(videoID: summary.id)
        } catch {
            XCTFail("wogg detail failed: \(error)")
            return
        }
        print("LIVE_WOGG_STAGE detail sources=\(detail.playSources.map { $0.name + " eps=\($0.episodes.count)" })")
        XCTAssertFalse(detail.playSources.isEmpty, "Expected at least one Quark source with video episodes")
        let episode = try XCTUnwrap(detail.playSources.first?.episodes.first)
        if let parsed = WoggEpisodeURL.parse(episode.rawURL) {
            print("LIVE_WOGG_STAGE firstEpisode share=\(parsed.shareID) name=\(parsed.fileName) pdir=\(parsed.pdirFID ?? "nil")")
        }
        let resolved: WoggResolvedPlayback
        do {
            resolved = try await wogg.resolvePlaybackURL(for: episode)
        } catch {
            XCTFail("wogg resolve failed: \(error)")
            return
        }
        print("LIVE_WOGG_STAGE resolve format=\(resolved.format) quality=\(resolved.qualityLabel)")
        XCTAssertTrue(resolved.format.isPlayable)
        let request = HTTPRequestFactory.request(url: resolved.url, timeout: 20)
        let (data, response) = try await URLSessionHTTPClient().send(request)
        XCTAssertTrue((200..<300).contains(response.statusCode) || response.statusCode == 206)
        XCTAssertFalse(data.isEmpty)
        print("LIVE_WOGG_RESULT searchCount=\(search.items.count) detail=\(detail.summary.name) sources=\(detail.playSources.count) episodes=\(detail.playSources.map(\.episodes.count)) quality=\(resolved.qualityLabel) format=\(resolved.format.badgeText) status=\(response.statusCode)")
    }

    func testLiveWoggPreAuthSystemPlayback() async throws {
        guard ProcessInfo.processInfo.environment["MACBOX_RUN_LIVE_WOGG_TESTS"] == "1" else {
            throw XCTSkip("Live network probe runs only when MACBOX_RUN_LIVE_WOGG_TESTS=1")
        }
        let wogg = WoggClient()
        let search = try await wogg.search(keyword: "古乐风华录")
        let summary = try XCTUnwrap(search.items.first(where: { $0.name.contains("古乐风华录") }) ?? search.items.first)
        let raw = try await wogg.fetchRawDetail(videoID: summary.id)
        let quarkLinks = raw.cloudLinks.filter { $0.provider == "夸克网盘" }
        let baiduLinks = raw.cloudLinks.filter { $0.provider == "百度网盘" }
        XCTAssertGreaterThanOrEqual(quarkLinks.count, 1)
        XCTAssertGreaterThanOrEqual(baiduLinks.count, 1)

        let detail = try await wogg.fetchDetail(videoID: summary.id)
        XCTAssertGreaterThanOrEqual(detail.playSources.count, 1)
        var summaries: [String] = []
        for source in detail.playSources.prefix(3) {
            guard let episode = source.episodes.first else { continue }
            let resolved = try await wogg.resolvePlaybackURL(for: episode)
            XCTAssertTrue(resolved.format.isPlayable)
            XCTAssertFalse(resolved.usedQuarkSession)
            let asset = AVURLAsset(url: resolved.url)
            let playable = try await asset.load(.isPlayable)
            let duration = try await asset.load(.duration)
            let tracks = try await asset.loadTracks(withMediaType: .video)
            let allTracks = try await asset.load(.tracks)
            let item = AVPlayerItem(asset: asset)
            let player = AVPlayer(playerItem: item)
            let deadline = Date().addingTimeInterval(20)
            while item.status == .unknown && Date() < deadline {
                try await Task.sleep(nanoseconds: 200_000_000)
            }
            let itemTracks = try await item.asset.loadTracks(withMediaType: .video)
            let seconds = duration.seconds
            print("LIVE_WOGG_TRACK_DEBUG source=\(source.name) ep=\(episode.title) fmt=\(resolved.format.badgeText) playable=\(playable) duration=\(seconds) videoTracks=\(tracks.count) allTracks=\(allTracks.count) itemStatus=\(item.status.rawValue) itemVideo=\(itemTracks.count) presentation=\(item.presentationSize) itemError=\(String(describing: item.error))")
            XCTAssertTrue(playable, "AVFoundation must recognize the resolved media")
            XCTAssertEqual(item.status, .readyToPlay, "AVPlayerItem must become ready to play")
            let size: CGSize
            if let firstTrack = tracks.first ?? itemTracks.first {
                size = try await firstTrack.load(.naturalSize)
            } else {
                size = item.presentationSize
            }
            XCTAssertTrue(seconds.isFinite && seconds > 0, "Expected positive media duration")
            XCTAssertGreaterThan(size.width, 0)
            XCTAssertGreaterThan(size.height, 0)
            player.pause()
            summaries.append("\(source.name)|\(episode.title)|\(resolved.format.badgeText)|\(resolved.qualityLabel)|AV=\(Int(size.width))x\(Int(size.height))|\(Int(seconds))s")
        }
        XCTAssertFalse(summaries.isEmpty)
        print("LIVE_WOGG_PLAYBACK_RESULT links quark=\(quarkLinks.count) baidu=\(baiduLinks.count) sources=\(detail.playSources.count) \(summaries.joined(separator: " ; "))")
    }

    func testLiveWoggPostAuthSystemPlayback() async throws {
        guard ProcessInfo.processInfo.environment["MACBOX_RUN_LIVE_WOGG_AUTH_TESTS"] == "1" else {
            throw XCTSkip("Live authenticated probe runs only when MACBOX_RUN_LIVE_WOGG_AUTH_TESTS=1")
        }
        let auth = QuarkAuthService()
        guard let credentials = auth.loadStoredCredentials() else {
            throw XCTSkip("No Quark session in Keychain; scan the QR code in MacBox first")
        }
        let wogg = WoggClient()
        let search = try await wogg.search(keyword: "古乐风华录")
        let summary = try XCTUnwrap(search.items.first(where: { $0.name.contains("古乐风华录") }) ?? search.items.first)
        let cookieNames = credentials.cookie.split(separator: ";").compactMap { part -> String? in
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let name = trimmed.split(separator: "=", maxSplits: 1).first, !name.isEmpty else { return nil }
            return String(name)
        }.sorted()
        print("LIVE_WOGG_AUTH_COOKIE_NAMES \(cookieNames.joined(separator: ","))")
        do {
            let sharedFidPlayback = try await wogg.quark.playProjectVideo(fid: "8c2f0c62406b4104a57ccacc42c21cb2", cookie: credentials.cookie)
            print("LIVE_WOGG_AUTH_SHARED_FID_PLAY ok quality=\(sharedFidPlayback.qualityLabel)")
        } catch {
            print("LIVE_WOGG_AUTH_SHARED_FID_PLAY error=\(error.localizedDescription)")
        }
        let raw = try await wogg.fetchRawDetail(videoID: summary.id)
        for link in raw.cloudLinks.filter({ $0.provider == "夸克网盘" && $0.shareID != nil }).prefix(3) {
            if let shareID = link.shareID, let listing = try? await wogg.quark.listShareFiles(shareID: shareID, passcode: link.passcode ?? "") {
                let sizes = listing.files.map(\.size).filter { $0 > 0 }.sorted()
                let first = listing.files.first
                print("LIVE_WOGG_AUTH_SHARE share=\(shareID) files=\(listing.files.count) minBytes=\(sizes.first ?? 0) maxBytes=\(sizes.last ?? 0) first=\(first?.fileName ?? "") firstBytes=\(first?.size ?? 0)")
                if shareID == "6db713017b37" {
                    for file in listing.files {
                        print("LIVE_WOGG_AUTH_SHARE_FILE name=\(file.fileName) bytes=\(file.size) fid=\(file.fid)")
                    }
                }
            }
        }
        let detail = try await wogg.fetchDetail(videoID: summary.id)
        let episode = try XCTUnwrap(detail.playSources.first?.episodes.first)
        let resolved = try await wogg.resolvePlaybackURL(for: episode, credentials: credentials)
        XCTAssertTrue(resolved.usedQuarkSession)
        let playlistSeconds = await Self.fetchPlaylistDuration(url: resolved.url)
        let asset = AVURLAsset(url: resolved.url)
        let playable = try await asset.load(.isPlayable)
        let duration = try await asset.load(.duration)
        let item = AVPlayerItem(asset: asset)
        let player = AVPlayer(playerItem: item)
        let deadline = Date().addingTimeInterval(20)
        while item.status == .unknown && Date() < deadline {
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        let seconds = duration.seconds
        print("LIVE_WOGG_AUTH_TRACK source=\(detail.playSources[0].name) ep=\(episode.title) fmt=\(resolved.format.badgeText) quality=\(resolved.qualityLabel) usedSession=\(resolved.usedQuarkSession) metaDuration=\(resolved.duration ?? -1) AV=\(seconds)s playlist=\(playlistSeconds)s playable=\(playable) status=\(item.status.rawValue) presentation=\(item.presentationSize)")
        XCTAssertTrue(playable)
        XCTAssertEqual(item.status, .readyToPlay)
        player.pause()
        print("LIVE_WOGG_AUTH_PLAYBACK_RESULT usedSession=\(resolved.usedQuarkSession) format=\(resolved.format.badgeText) quality=\(resolved.qualityLabel) avDuration=\(Int(seconds))s playlistDuration=\(Int(playlistSeconds))s")
    }

    func testLiveWoggFullPlaybackViaOfficialSave() async throws {
        guard ProcessInfo.processInfo.environment["MACBOX_RUN_LIVE_WOGG_SAVE_TESTS"] == "1" else {
            throw XCTSkip("Official save/full-play probe runs only when MACBOX_RUN_LIVE_WOGG_SAVE_TESTS=1 with owner consent")
        }
        let auth = QuarkAuthService()
        guard let credentials = auth.loadStoredCredentials() else {
            throw XCTSkip("No Quark session in Keychain")
        }
        let wogg = WoggClient()
        let search = try await wogg.search(keyword: "古乐风华录")
        let summary = try XCTUnwrap(search.items.first(where: { $0.name.contains("古乐风华录") }) ?? search.items.first)
        let detail = try await wogg.fetchDetail(videoID: summary.id)
        let source = try XCTUnwrap(detail.playSources.first)
        let episode = try XCTUnwrap(source.episodes.first)
        let parsed = try XCTUnwrap(WoggEpisodeURL.parse(episode.rawURL))
        print("LIVE_WOGG_SAVE_STAGE source=\(source.name) episode=\(episode.title) file=\(parsed.fileName) share=\(parsed.shareID)")
        let info = try await wogg.quark.getShareToken(shareID: parsed.shareID)
        let freshToken = try await wogg.quark.freshShareFileToken(
            shareID: parsed.shareID,
            stoken: info.stoken,
            fid: parsed.fid,
            pdirFID: parsed.pdirFID
        )
        let taskID = try await wogg.quark.saveShareFile(
            shareID: parsed.shareID,
            stoken: info.stoken,
            fid: parsed.fid,
            fidToken: freshToken,
            cookie: credentials.cookie
        )
        print("LIVE_WOGG_SAVE_STAGE taskCreated=true")
        var savedFID: String?
        var playbackInfo: QuarkPlaybackInfo?
        var playbackError: Error?
        do {
            let state = try await wogg.quark.waitForSaveTask(taskID: taskID, cookie: credentials.cookie)
            savedFID = state.savedFIDs.first
            print("LIVE_WOGG_SAVE_STAGE saved fidCount=\(state.savedFIDs.count) status=\(state.status ?? -1)")
            guard let fid = savedFID, !fid.isEmpty else {
                throw QuarkError.invalidResponse("save task finished without save_as_top_fids")
            }
            playbackInfo = try await wogg.quark.playProjectVideo(fid: fid, cookie: credentials.cookie)
        } catch {
            playbackError = error
        }
        var cleanupRemoved = -1
        if let fid = savedFID {
            do {
                cleanupRemoved = try await wogg.quark.cleanupSavedFile(fid: fid, cookie: credentials.cookie)
            } catch {
                print("LIVE_WOGG_SAVE_CLEANUP error=\(error.localizedDescription)")
            }
        }
        print("LIVE_WOGG_SAVE_CLEANUP removed=\(cleanupRemoved) hadSavedFID=\(savedFID != nil)")
        if let playbackError { throw playbackError }
        let playback = try XCTUnwrap(playbackInfo)
        let playlistSeconds = await Self.fetchPlaylistDuration(url: playback.url)
        let asset = AVURLAsset(url: playback.url)
        let playable = try await asset.load(.isPlayable)
        let duration = try await asset.load(.duration)
        let item = AVPlayerItem(asset: asset)
        let player = AVPlayer(playerItem: item)
        let deadline = Date().addingTimeInterval(25)
        while item.status == .unknown && Date() < deadline {
            try await Task.sleep(nanoseconds: 200_000_000)
        }
        let seconds = duration.seconds
        let target = CMTime(seconds: min(180, max(125, seconds.isFinite ? seconds / 2 : 140)), preferredTimescale: 600)
        let seekFinished: Bool = await withCheckedContinuation { continuation in
            player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { finished in
                continuation.resume(returning: finished)
            }
        }
        let afterSeek = player.currentTime().seconds
        let track = playback
        print("LIVE_WOGG_SAVE_TRACK host=\(track.url.host ?? "") format=\(track.format) quality=\(track.qualityLabel) resolution=\(track.resolution ?? "") width=\(track.width ?? 0) height=\(track.height ?? 0) codec=\(track.codec ?? "") metaDuration=\(track.duration ?? -1) AV=\(seconds)s playlist=\(playlistSeconds)s playable=\(playable) status=\(item.status.rawValue) presentation=\(item.presentationSize) seekFinished=\(seekFinished) currentAfterSeek=\(afterSeek)s")
        XCTAssertTrue(playable)
        XCTAssertEqual(item.status, .readyToPlay)
        XCTAssertTrue(seconds.isFinite && seconds > 121, "Official saved playback must exceed the 121s public preview, got \(seconds)")
        XCTAssertGreaterThan(afterSeek, 121, "Seek should reach beyond the public preview limit; got \(afterSeek)")
        player.pause()
        print("LIVE_WOGG_SAVE_PLAYBACK_RESULT quality=\(track.qualityLabel) avDuration=\(Int(seconds))s playlistDuration=\(Int(playlistSeconds))s cleanupRemoved=\(cleanupRemoved)")
    }

    private static func fetchPlaylistDuration(url: URL) async -> Double {
        guard url.absoluteString.lowercased().contains(".m3u8") else { return 0 }
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let text = String(data: data, encoding: .utf8) else { return 0 }
        var total = 0.0
        let regex = try? NSRegularExpression(pattern: "#EXTINF:([0-9.]+)")
        let ns = text as NSString
        regex?.enumerateMatches(in: text, range: NSRange(location: 0, length: ns.length)) { match, _, _ in
            guard let match, match.numberOfRanges > 1 else { return }
            total += Double(ns.substring(with: match.range(at: 1))) ?? 0
        }
        return total
    }

    func testLiveQuarkQRCodeCreationAndWaitingPoll() async throws {
        guard ProcessInfo.processInfo.environment["MACBOX_RUN_LIVE_WOGG_TESTS"] == "1" else {
            throw XCTSkip("Live network probe runs only when MACBOX_RUN_LIVE_WOGG_TESTS=1")
        }
        let auth = QuarkAuthService(credentialStore: InMemoryQuarkCredentialStore())
        let qr = try await auth.createQRCode()
        XCTAssertEqual(qr.loginURL.host?.lowercased(), "su.quark.cn")
        XCTAssertNotNil(URLComponents(url: qr.loginURL, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "token" })?.value)
        let result = try await auth.pollQRCode(token: qr.token)
        XCTAssertEqual(result, .waiting)
        let names = auth.sessionCookieNamesForDiagnostics()
        print("LIVE_QUARK_QR_RESULT host=\(qr.loginURL.host ?? "") waiting=true cookieNames=\(names.joined(separator: ",")) hasCSRF=\(names.contains("ctoken"))")
    }

    func testKeychainCredentialStoreRoundTrip() throws {
        guard ProcessInfo.processInfo.environment["MACBOX_RUN_KEYCHAIN_TESTS"] == "1" else {
            throw XCTSkip("Keychain probe runs only when MACBOX_RUN_KEYCHAIN_TESTS=1")
        }
        let store = KeychainQuarkCredentialStore(service: "dev.macbox.prototype.quark.test.\(UUID().uuidString)", account: "probe")
        defer { try? store.clearCookieData() }
        let payload = Data("probe-value".utf8)
        try store.saveCookieData(payload)
        XCTAssertEqual(try store.loadCookieData(), payload)
        try store.saveCookieData(Data("probe-value-2".utf8))
        XCTAssertEqual(try store.loadCookieData(), Data("probe-value-2".utf8))
        try store.clearCookieData()
        XCTAssertNil(try store.loadCookieData())
        print("LIVE_KEYCHAIN_RESULT roundtrip=true")
    }
}
