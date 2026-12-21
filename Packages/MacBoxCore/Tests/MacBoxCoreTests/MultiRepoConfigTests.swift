import XCTest
@testable import MacBoxCore

private final class MultiRepoMockHTTPClient: HTTPClient, @unchecked Sendable {
    typealias Handler = (URLRequest) throws -> (Data, Int)
    private let handler: Handler
    private(set) var requestedURLs: [String] = []
    private let lock = NSLock()

    init(handler: @escaping Handler) {
        self.handler = handler
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let urlString = request.url?.absoluteString ?? ""
        lock.lock()
        requestedURLs.append(urlString)
        lock.unlock()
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

final class MultiRepoConfigTests: XCTestCase {
    private func siteConfig(name: String, sites: [(key: String, name: String, type: String, api: String)]) -> String {
        let items = sites.map { site in
            """
            {"key":"\(site.key)","name":"\(site.name)","type":\(site.type),"api":"\(site.api)"}
            """
        }.joined(separator: ",")
        return #"{"name":"\#(name)","sites":[\#(items)]}"#
    }

    // MARK: - Parser formats

    func testParsesCanonicalFongMiUrlsArrayAndResolvesRelativeURLs() throws {
        let json = """
        {
          "name": "多仓总入口",
          "urls": [
            {"name": "甲仓", "url": "./repo-a.json"},
            {"name": "乙仓", "url": "../shared/repo-b.json"},
            {"name": "丙仓", "url": "https://other.example.com/c.json"}
          ]
        }
        """
        let base = URL(string: "https://root.example.com/dir/index.json")!
        let document = try MultiRepoConfigParser.parse(jsonString: json, baseURL: base)
        guard case .directory(let directory) = document else {
            return XCTFail("Expected directory, got \(document)")
        }
        XCTAssertEqual(directory.name, "多仓总入口")
        XCTAssertEqual(directory.entries.map(\.name), ["甲仓", "乙仓", "丙仓"])
        XCTAssertEqual(directory.entries[0].resolvedURL?.absoluteString, "https://root.example.com/dir/repo-a.json")
        XCTAssertEqual(directory.entries[1].resolvedURL?.absoluteString, "https://root.example.com/shared/repo-b.json")
        XCTAssertEqual(directory.entries[2].resolvedURL?.absoluteString, "https://other.example.com/c.json")
    }

    func testParsesCommonFieldVariantsAndStringEntries() throws {
        let base = URL(string: "https://root.example.com/index.json")!

        let repos = try MultiRepoConfigParser.parse(
            jsonString: #"{"repos":[{"title":"仓储一","link":"https://a.example.com/a.json"},"https://b.example.com/b.json"]}"#,
            baseURL: base
        )
        guard case .directory(let reposDir) = repos else { return XCTFail("repos variant not recognized") }
        XCTAssertEqual(reposDir.entries.map(\.name), ["仓储一", "b.example.com"])
        XCTAssertEqual(reposDir.entries.map(\.resolvedURL?.absoluteString), ["https://a.example.com/a.json", "https://b.example.com/b.json"])

        let storeHouse = try MultiRepoConfigParser.parse(
            jsonString: #"{"storeHouse":[{"name":"影视仓仓","address":"http://x.example.com/x.json"},{"desc":"别名","url":"http://y.example.com/y.json"}]}"#,
            baseURL: base
        )
        guard case .directory(let storeDir) = storeHouse else { return XCTFail("storeHouse variant not recognized") }
        XCTAssertEqual(storeDir.entries.map(\.name), ["影视仓仓", "别名"])

        let wrapped = try MultiRepoConfigParser.parse(
            jsonString: #"{"name":"包一层的仓","data":{"configs":["https://c.example.com/c.json"]}}"#,
            baseURL: base
        )
        guard case .directory(let wrappedDir) = wrapped else { return XCTFail("wrapped variant not recognized") }
        XCTAssertEqual(wrappedDir.name, "包一层的仓")
        XCTAssertEqual(wrappedDir.entries.count, 1)

        let mapForm = try MultiRepoConfigParser.parse(
            jsonString: #"{"urls":{"仓甲":"https://a.example.com/a.json","仓乙":"https://b.example.com/b.json"}}"#,
            baseURL: base
        )
        guard case .directory(let mapDir) = mapForm else { return XCTFail("map variant not recognized") }
        XCTAssertEqual(Set(mapDir.entries.map(\.name)), Set(["仓甲", "仓乙"]))
        XCTAssertEqual(Set(mapDir.entries.compactMap(\.resolvedURL?.absoluteString)), Set(["https://a.example.com/a.json", "https://b.example.com/b.json"]))

        let arrayRoot = try MultiRepoConfigParser.parse(
            jsonString: #"[{"name":"根数组仓","url":"https://d.example.com/d.json"}]"#,
            baseURL: base
        )
        guard case .directory(let arrayDir) = arrayRoot else { return XCTFail("array root not recognized") }
        XCTAssertEqual(arrayDir.entries.first?.name, "根数组仓")

        let bareMap = try MultiRepoConfigParser.parse(
            jsonString: #"{"仓一":"https://e.example.com/e.json","仓二":"https://f.example.com/f.json"}"#,
            baseURL: base
        )
        guard case .directory(let bareDir) = bareMap else { return XCTFail("bare map not recognized") }
        XCTAssertEqual(bareDir.entries.count, 2)
    }

    func testConfigWithSitesTakesPrecedenceOverRepositoryKeys() throws {
        let json = """
        {
          "name": "普通配置",
          "urls": [{"name": "误报仓", "url": "https://x.example.com/x.json"}],
          "sites": [{"key":"a","name":"A","type":1,"api":"https://a.example.com/api.php/provide/vod/"}]
        }
        """
        let document = try MultiRepoConfigParser.parse(jsonString: json)
        guard case .config(let config) = document else {
            return XCTFail("Expected normal config")
        }
        XCTAssertEqual(config.sites.count, 1)
        XCTAssertEqual(config.name, "普通配置")
    }

    // MARK: - Recursive loading / failures / protection

    func testLoadsChildrenConcurrentlyIsolatedFailuresAndNestedDirectory() async throws {
        let rootBase = URL(string: "https://root.example.com/index.json")!
        let directoryJSON = """
        {
          "urls": [
            {"name": "甲仓", "url": "./a.json"},
            {"name": "乙仓", "url": "./b.json"},
            {"name": "坏仓", "url": "./broken.json"},
            {"name": "嵌套仓", "url": "./nested.json"}
          ]
        }
        """
        guard case .directory(let directory) = try MultiRepoConfigParser.parse(jsonString: directoryJSON, baseURL: rootBase) else {
            return XCTFail("Expected directory")
        }

        let mock = MultiRepoMockHTTPClient { request in
            let path = request.url?.path ?? ""
            switch path {
            case "/a.json":
                let json = #"{"name":"甲仓内部名","sites":[{"key":"a","name":"站点A","type":1,"api":"https://cms-a.example.com/api.php/provide/vod/"}]}"#
                return (Data(json.utf8), 200)
            case "/b.json":
                let json = #"{"name":"乙仓内部名","sites":[{"key":"b","name":"站点B","type":3,"api":"csp_B"}]}"#
                return (Data(json.utf8), 200)
            case "/broken.json":
                return (Data("server error".utf8), 500)
            case "/nested.json":
                let json = #"{"urls":[{"name":"孙仓","url":"./nested-c.json"}]}"#
                return (Data(json.utf8), 200)
            case "/nested-c.json":
                let json = #"{"name":"孙仓内部名","sites":[{"key":"c","name":"站点C","type":1,"api":"https://cms-c.example.com/api.php/provide/vod/"}]}"#
                return (Data(json.utf8), 200)
            default:
                XCTFail("Unexpected request \(path)")
                return (Data(), 404)
            }
        }
        let loader = MultiRepoLoader(httpClient: mock, options: MultiRepoLoadOptions(maxDepth: 3))

        let nodes = await loader.loadChildren(of: directory, baseURL: rootBase)
        XCTAssertEqual(nodes.count, 4)

        XCTAssertEqual(nodes[0].name, "甲仓")
        XCTAssertEqual(nodes[0].config?.sites.first?.name, "站点A")
        XCTAssertEqual(nodes[0].urlString, "https://root.example.com/a.json")

        XCTAssertEqual(nodes[1].name, "乙仓")
        XCTAssertEqual(nodes[1].config?.sites.first?.compatibility.unsupportedReason?.kind, .cspSpider)

        XCTAssertNotNil(nodes[2].error)
        XCTAssertTrue(nodes[2].error?.contains("500") ?? false)
        XCTAssertTrue(nodes[2].urlString?.hasSuffix("/broken.json") ?? false)

        XCTAssertTrue(nodes[3].isDirectory)
        XCTAssertEqual(nodes[3].name, "嵌套仓")
        XCTAssertEqual(nodes[3].children.count, 1)
        XCTAssertEqual(nodes[3].children.first?.name, "孙仓")
        XCTAssertEqual(nodes[3].children.first?.config?.sites.first?.name, "站点C")
        XCTAssertEqual(nodes[3].children.first?.depth, 2)
        // failed node did not prevent the other three from loading
        XCTAssertEqual(mock.requestedURLs.count, 5)
    }

    func testDetectsCycleBetweenRepositories() async throws {
        let rootBase = URL(string: "https://root.example.com/index.json")!
        let directoryJSON = #"{"urls":[{"name":"A仓","url":"./a.json"}]}"#
        guard case .directory(let directory) = try MultiRepoConfigParser.parse(jsonString: directoryJSON, baseURL: rootBase) else {
            return XCTFail("Expected directory")
        }
        let mock = MultiRepoMockHTTPClient { request in
            switch request.url?.path ?? "" {
            case "/a.json":
                return (Data(#"{"urls":[{"name":"B仓","url":"./b.json"}]}"#.utf8), 200)
            case "/b.json":
                return (Data(#"{"urls":[{"name":"A仓","url":"./a.json"}]}"#.utf8), 200)
            default:
                XCTFail("Unexpected request \(request.url?.absoluteString ?? "")")
                return (Data(), 404)
            }
        }
        let loader = MultiRepoLoader(httpClient: mock, options: MultiRepoLoadOptions(maxDepth: 5))
        let nodes = await loader.loadChildren(of: directory, baseURL: rootBase)
        let bNode = try XCTUnwrap(nodes.first?.children.first)
        XCTAssertEqual(bNode.name, "B仓")
        let cycleNode = try XCTUnwrap(bNode.children.first)
        XCTAssertTrue(cycleNode.error?.contains("循环") ?? false, "Expected cycle error, got \(String(describing: cycleNode.error))")
        XCTAssertEqual(mock.requestedURLs.filter { $0.hasSuffix("/a.json") }.count, 1)
        XCTAssertEqual(mock.requestedURLs.filter { $0.hasSuffix("/b.json") }.count, 1)
    }

    func testDetectsReferenceBackToRootConfig() async throws {
        let rootBase = URL(string: "https://root.example.com/index.json")!
        let directoryJSON = #"{"urls":[{"name":"回指仓","url":"./index.json"}]}"#
        guard case .directory(let directory) = try MultiRepoConfigParser.parse(jsonString: directoryJSON, baseURL: rootBase) else {
            return XCTFail("Expected directory")
        }
        let mock = MultiRepoMockHTTPClient { _ in
            XCTFail("Root config should not be fetched again")
            return (Data(), 500)
        }
        let loader = MultiRepoLoader(httpClient: mock)
        let nodes = await loader.loadChildren(of: directory, baseURL: rootBase)
        XCTAssertTrue(nodes.first?.error?.contains("循环") ?? false)
        XCTAssertTrue(mock.requestedURLs.isEmpty)
    }

    func testEnforcesMaximumNestingDepth() async throws {
        let rootBase = URL(string: "https://root.example.com/index.json")!
        let directoryJSON = #"{"urls":[{"name":"一级","url":"./d1.json"}]}"#
        guard case .directory(let directory) = try MultiRepoConfigParser.parse(jsonString: directoryJSON, baseURL: rootBase) else {
            return XCTFail("Expected directory")
        }
        let mock = MultiRepoMockHTTPClient { request in
            switch request.url?.path ?? "" {
            case "/d1.json":
                return (Data(#"{"urls":[{"name":"二级","url":"./d2.json"}]}"#.utf8), 200)
            case "/d2.json":
                return (Data(#"{"urls":[{"name":"三级","url":"./d3.json"}]}"#.utf8), 200)
            case "/d3.json":
                return (Data(#"{"sites":[{"key":"x","name":"深层站点","type":1,"api":"https://x.example.com/api"}]}"#.utf8), 200)
            default:
                XCTFail("Depth guard should stop before \(request.url?.path ?? "")")
                return (Data(), 404)
            }
        }
        let loader = MultiRepoLoader(httpClient: mock, options: MultiRepoLoadOptions(maxDepth: 2))
        let nodes = await loader.loadChildren(of: directory, baseURL: rootBase)
        let d2 = try XCTUnwrap(nodes.first?.children.first)
        let d3 = try XCTUnwrap(d2.children.first)
        XCTAssertTrue(d3.error?.contains("最大深度") ?? false, "Expected depth error, got \(String(describing: d3.error))")
        XCTAssertFalse(mock.requestedURLs.contains { $0.hasSuffix("/d3.json") })
    }

    func testSkipsDuplicateSiblingReferenceWithClearError() async throws {
        let rootBase = URL(string: "https://root.example.com/index.json")!
        let directoryJSON = """
        {"urls":[{"name":"第一次","url":"./a.json"},{"name":"第二次","url":"./a.json"}]}
        """
        guard case .directory(let directory) = try MultiRepoConfigParser.parse(jsonString: directoryJSON, baseURL: rootBase) else {
            return XCTFail("Expected directory")
        }
        let mock = MultiRepoMockHTTPClient { request in
            XCTAssertEqual(request.url?.path, "/a.json")
            let json = #"{"sites":[{"key":"a","name":"站点A","type":1,"api":"https://a.example.com/api"}]}"#
            return (Data(json.utf8), 200)
        }
        let loader = MultiRepoLoader(httpClient: mock)
        let nodes = await loader.loadChildren(of: directory, baseURL: rootBase)
        XCTAssertEqual(nodes.count, 2)
        XCTAssertNotNil(nodes[0].config)
        XCTAssertTrue(nodes[1].error?.contains("重复") ?? false)
        XCTAssertEqual(mock.requestedURLs.count, 1)
    }

    func testLoadsLocalFileRepositoriesRelativeToLocalRootAndBlocksWhenDisallowed() async throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacBoxMultiRepoLocal-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let rootURL = dir.appendingPathComponent("root.json")
        let childURL = dir.appendingPathComponent("child.json")
        try Data(#"{"urls":[{"name":"本地仓","url":"./child.json"}]}"#.utf8).write(to: rootURL)
        try Data(siteConfig(name: "本地子仓", sites: [("a", "本地站点", "1", "https://local.example.com/api")]).utf8).write(to: childURL)

        guard case .directory(let directory) = try MultiRepoConfigParser.parse(jsonString: try String(contentsOf: rootURL), baseURL: rootURL) else {
            return XCTFail("Expected directory")
        }
        XCTAssertEqual(directory.entries.first?.resolvedURL?.standardizedFileURL, childURL.standardizedFileURL)

        let mock = MultiRepoMockHTTPClient { _ in
            XCTFail("Local file loading should not hit HTTP")
            return (Data(), 500)
        }
        let allowed = MultiRepoLoader(httpClient: mock, options: MultiRepoLoadOptions(allowFileURLs: true))
        let nodes = await allowed.loadChildren(of: directory, baseURL: rootURL)
        XCTAssertEqual(nodes.first?.name, "本地仓")
        XCTAssertEqual(nodes.first?.config?.sites.first?.name, "本地站点")

        let blocked = MultiRepoLoader(httpClient: mock, options: MultiRepoLoadOptions(allowFileURLs: false))
        let blockedNodes = await blocked.loadChildren(of: directory, baseURL: nil)
        XCTAssertTrue(blockedNodes.first?.error?.contains("file://") ?? false)
    }

    func testFetchDocumentAcceptsMultiRepoRootAndNormalConfig() async throws {
        let mock = MultiRepoMockHTTPClient { request in
            switch request.url?.host ?? "" {
            case "root.example.com":
                return (Data(#"{"urls":[{"name":"仓A","url":"https://a.example.com/a.json"}]}"#.utf8), 200)
            default:
                return (Data(#"{"sites":[{"key":"a","name":"A","type":1,"api":"https://a.example.com/api"}]}"#.utf8), 200)
            }
        }
        let loader = MultiRepoLoader(httpClient: mock)
        let directoryResult = try await loader.fetchDocument(from: URL(string: "https://root.example.com/index.json")!)
        guard case .directory(let directory) = directoryResult.document else {
            return XCTFail("Expected directory document")
        }
        XCTAssertEqual(directory.entries.count, 1)

        let configResult = try await loader.fetchDocument(from: URL(string: "https://a.example.com/a.json")!)
        guard case .config(let config) = configResult.document else {
            return XCTFail("Expected config document")
        }
        XCTAssertEqual(config.sites.count, 1)
    }

    // MARK: - Existing real configs (captured from this machine's MacBox state)

    func testParsesExistingRealTVBoxConfigsAsNormalConfigs() throws {
        let fixturesDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("Fixtures", isDirectory: true)

        let fantaiURL = fixturesDir.appendingPathComponent("real-fantaiying-49.json")
        let fantaiData = try Data(contentsOf: fantaiURL)
        let fantaiDoc = try MultiRepoConfigParser.parse(data: fantaiData, baseURL: URL(string: "http://www.xn--sss604efuw.cc/tv"))
        guard case .config(let fantai) = fantaiDoc else {
            return XCTFail("Real 49-site config must be recognized as a normal config, not a directory")
        }
        XCTAssertEqual(fantai.sites.count, 49)
        // The shared classifier now recognizes 玩偶哥哥 (csp_WoGGGuard) as a
        // supported cloud/Web source; other csp_ spiders remain unsupported.
        XCTAssertEqual(fantai.supportedSites.count, 1)
        XCTAssertEqual(fantai.unsupportedSites.count, 48)
        XCTAssertTrue(fantai.sites.contains {
            $0.name.contains("玩偶哥哥") && $0.compatibility.isSupported && $0.compatibility.unsupportedReason == nil
        })
        XCTAssertTrue(fantai.sites.contains {
            $0.name.contains("AI剧") && $0.compatibility.unsupportedReason?.code == "csp_ 爬虫"
        })

        let liucnURL = fixturesDir.appendingPathComponent("real-liucn-234.json")
        let liucnData = try Data(contentsOf: liucnURL)
        let liucnDoc = try MultiRepoConfigParser.parse(data: liucnData, baseURL: URL(string: "https://raw.liucn.cc/box/m.json"))
        guard case .config(let liucn) = liucnDoc else {
            return XCTFail("Real 234-site config must be recognized as a normal config")
        }
        XCTAssertEqual(liucn.sites.count, 234)
        XCTAssertEqual(liucn.supportedSites.count, 13)
        XCTAssertEqual(liucn.unsupportedSites.count, 221)
        XCTAssertEqual(liucn.supportedSites.count + liucn.unsupportedSites.count, liucn.sites.count)
    }
}
