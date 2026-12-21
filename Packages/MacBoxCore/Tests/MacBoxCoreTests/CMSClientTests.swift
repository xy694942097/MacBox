import XCTest
@testable import MacBoxCore

private final class MockHTTPClient: HTTPClient, @unchecked Sendable {
    typealias Handler = (URLRequest) throws -> (Data, Int)
    private let handler: Handler
    private(set) var requests: [URLRequest] = []

    init(handler: @escaping Handler) {
        self.handler = handler
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        let (data, status) = try handler(request)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json; charset=utf-8"]
        )!
        return (data, response)
    }
}

final class CMSClientTests: XCTestCase {
    private let base = URL(string: "https://cms.example.com/api.php/provide/vod/")!

    func testFetchCategoriesListSearchAndDetailUseExpectedURLs() async throws {
        let mock = MockHTTPClient { request in
            let url = request.url!
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            let items = Dictionary(uniqueKeysWithValues: (components.queryItems ?? []).map { ($0.name, $0.value ?? "") })
            switch items["ac"] {
            case "list":
                return (Data(#"{"code":1,"class":[{"type_id":1,"type_name":"电影"},{"type_id":2,"type_name":"剧集"}],"list":[],"page":1,"pagecount":1}"#.utf8), 200)
            case "videolist" where items["wd"] != nil:
                XCTAssertEqual(items["wd"], "星海")
                XCTAssertEqual(items["pg"], "1")
                return (Data(#"{"code":1,"page":1,"pagecount":1,"list":[{"vod_id":101,"vod_name":"星海航线"}]}"#.utf8), 200)
            case "videolist":
                XCTAssertEqual(items["t"], "2")
                XCTAssertEqual(items["pg"], "2")
                return (Data(#"{"code":1,"page":2,"pagecount":3,"list":[{"vod_id":101,"vod_name":"星海航线"}]}"#.utf8), 200)
            case "detail":
                XCTAssertEqual(items["ids"], "101")
                return (Data(#"{"code":1,"list":[{"vod_id":101,"vod_name":"星海航线","vod_play_from":"m3u8","vod_play_url":"第1集$https://cdn.example.com/1.m3u8"}]}"#.utf8), 200)
            default:
                XCTFail("Unexpected URL: \(url)")
                return (Data("{}".utf8), 404)
            }
        }
        let client = CMSClient(httpClient: mock)

        let categories = try await client.fetchCategories(baseURL: base)
        XCTAssertEqual(categories.map(\.name), ["电影", "剧集"])

        let page = try await client.fetchVideos(baseURL: base, categoryId: "2", page: 2)
        XCTAssertEqual(page.page, 2)
        XCTAssertEqual(page.pageCount, 3)

        let search = try await client.search(baseURL: base, keyword: " 星海 ", page: 1)
        XCTAssertEqual(search.items.first?.name, "星海航线")

        let detail = try await client.fetchDetail(baseURL: base, videoID: "101")
        XCTAssertEqual(detail.playSources.first?.episodes.first?.rawURL, "https://cdn.example.com/1.m3u8")

        XCTAssertEqual(mock.requests.count, 4)
        XCTAssertEqual(mock.requests[0].value(forHTTPHeaderField: "User-Agent"), "MacBox/0.1 (macOS; local prototype)")
    }

    func testSearchRejectsEmptyKeywordWithoutRequest() async {
        let mock = MockHTTPClient { _ in
            XCTFail("No request should be sent")
            return (Data(), 500)
        }
        let client = CMSClient(httpClient: mock)
        do {
            _ = try await client.search(baseURL: base, keyword: "   ", page: 1)
            XCTFail("Expected invalidKeyword")
        } catch {
            XCTAssertEqual(error as? CMSError, .invalidKeyword)
        }
        XCTAssertTrue(mock.requests.isEmpty)
    }

    func testDetailFallsBackToLegacyEndpointOnAPIError() async throws {
        let mock = MockHTTPClient { request in
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems ?? []
            let ac = items.first(where: { $0.name == "ac" })?.value
            let ids = items.first(where: { $0.name == "ids" })?.value
            XCTAssertEqual(ids, "101")
            if ac == "detail" {
                return (Data(#"{"code":0,"msg":"ac=detail not supported"}"#.utf8), 200)
            }
            XCTAssertEqual(ac, "videolist")
            return (Data(#"{"code":1,"list":[{"vod_id":101,"vod_name":"回退影片","vod_play_from":"mp4","vod_play_url":"正片$https://cdn.example.com/101.mp4"}]}"#.utf8), 200)
        }
        let client = CMSClient(httpClient: mock)
        let detail = try await client.fetchDetail(baseURL: base, videoID: "101")
        XCTAssertEqual(detail.summary.name, "回退影片")
        XCTAssertEqual(detail.playSources.first?.episodes.first?.rawURL, "https://cdn.example.com/101.mp4")
        XCTAssertEqual(mock.requests.count, 2)
    }

    func testDetailFallsBackWhenPrimaryHasNoEpisodes() async throws {
        let mock = MockHTTPClient { request in
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems ?? []
            let ac = items.first(where: { $0.name == "ac" })?.value
            if ac == "detail" {
                return (Data(#"{"code":1,"list":[{"vod_id":7,"vod_name":"无源"}]}"#.utf8), 200)
            }
            return (Data(#"{"code":1,"list":[{"vod_id":7,"vod_name":"无源","vod_play_url":"https://cdn.example.com/7.mp4"}]}"#.utf8), 200)
        }
        let client = CMSClient(httpClient: mock)
        let detail = try await client.fetchDetail(baseURL: base, videoID: "7")
        XCTAssertEqual(detail.playSources.count, 1)
        XCTAssertEqual(mock.requests.count, 2)
    }

    func testDetailFallsBackWhenPrimaryReturnsHTML() async throws {
        let mock = MockHTTPClient { request in
            let items = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems ?? []
            let ac = items.first(where: { $0.name == "ac" })?.value
            if ac == "detail" {
                return (Data("<html>error</html>".utf8), 200)
            }
            return (Data(#"{"code":1,"list":[{"vod_id":8,"vod_name":"回退","vod_play_url":"https://cdn.example.com/8.mp4"}]}"#.utf8), 200)
        }
        let client = CMSClient(httpClient: mock)
        let detail = try await client.fetchDetail(baseURL: base, videoID: "8")
        XCTAssertEqual(detail.summary.name, "回退")
    }

    func testHTTPFailureAndInvalidJSONSurfaceClearErrors() async {
        let failing = MockHTTPClient { _ in (Data("server error".utf8), 500) }
        let client = CMSClient(httpClient: failing)
        do {
            _ = try await client.fetchCategories(baseURL: base)
            XCTFail("Expected httpStatus")
        } catch {
            XCTAssertEqual(error as? CMSError, .httpStatus(500))
            XCTAssertTrue(error.localizedDescription.contains("HTTP 500"))
        }

        let html = MockHTTPClient { _ in (Data("<html><body>anti-bot</body></html>".utf8), 200) }
        let client2 = CMSClient(httpClient: html)
        do {
            _ = try await client2.fetchVideos(baseURL: base, categoryId: "1", page: 1)
            XCTFail("Expected invalidJSON")
        } catch {
            guard case .invalidJSON = error as? CMSError else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
            XCTAssertTrue(error.localizedDescription.contains("格式错误"))
        }
    }

    func testNetworkErrorIsPreserved() async {
        let mock = MockHTTPClient { _ in throw CMSError.network("无法连接到服务器") }
        let client = CMSClient(httpClient: mock)
        do {
            _ = try await client.fetchCategories(baseURL: base)
            XCTFail("Expected network error")
        } catch {
            XCTAssertEqual(error as? CMSError, .network("无法连接到服务器"))
        }
    }
}

final class RemoteConfigServiceTests: XCTestCase {
    func testFetchesAndParsesRemoteConfig() async throws {
        let raw = #"{"name":"远程配置","sites":[{"key":"a","name":"A","type":1,"api":"https://example.com/api.php/provide/vod/"}]}"#
        let mock = MockHTTPClient { request in
            XCTAssertEqual(request.url?.absoluteString, "https://config.example.com/tvbox.json")
            return (Data(raw.utf8), 200)
        }
        let service = RemoteConfigService(httpClient: mock)
        let result = try await service.fetchConfig(from: URL(string: "https://config.example.com/tvbox.json")!)
        XCTAssertEqual(result.rawContent, raw)
        XCTAssertEqual(result.config.name, "远程配置")
        XCTAssertEqual(result.config.sites.count, 1)
    }

    func testRejectsNonJSONAndHTTPErrors() async {
        let html = MockHTTPClient { _ in (Data("<html>nope</html>".utf8), 200) }
        do {
            _ = try await RemoteConfigService(httpClient: html).fetchConfig(from: URL(string: "https://config.example.com/tvbox.json")!)
            XCTFail("Expected error")
        } catch {
            guard case TVBoxConfigError.invalidJSON = error else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
        }

        let notFound = MockHTTPClient { _ in (Data("missing".utf8), 404) }
        do {
            _ = try await RemoteConfigService(httpClient: notFound).fetchConfig(from: URL(string: "https://config.example.com/tvbox.json")!)
            XCTFail("Expected error")
        } catch {
            XCTAssertEqual(error as? CMSError, .httpStatus(404))
        }

        let invalidURL = URL(string: "ftp://config.example.com/tvbox.json")!
        do {
            _ = try await RemoteConfigService(httpClient: html).fetchConfig(from: invalidURL)
            XCTFail("Expected error")
        } catch {
            guard case CMSError.invalidURL = error else {
                return XCTFail("Expected invalidURL, got \(error)")
            }
        }
    }
}
