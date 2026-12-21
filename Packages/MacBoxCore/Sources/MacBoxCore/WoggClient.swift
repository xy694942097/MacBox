import Foundation

// MARK: - Models

public struct WoggCloudLink: Equatable, Sendable, Identifiable {
    public let id: String
    public let provider: String
    public let urlString: String
    public let title: String
    public let shareID: String?
    public let passcode: String?
}

public struct WoggRawDetail: Equatable, Sendable {
    public let summary: CMSVideoSummary
    public let content: String?
    public let director: String?
    public let actors: String?
    public let area: String?
    public let language: String?
    public let score: String?
    public let updatedAt: String?
    public let cloudLinks: [WoggCloudLink]
}

public struct WoggResolvedPlayback: Equatable, Sendable {
    public let url: URL
    public let format: MediaFormat
    public let qualityLabel: String
    public let width: Int?
    public let height: Int?
    public let duration: Double?
    public let usedQuarkSession: Bool
    public let savedFID: String?

    public init(
        url: URL,
        format: MediaFormat,
        qualityLabel: String,
        width: Int?,
        height: Int?,
        duration: Double?,
        usedQuarkSession: Bool,
        savedFID: String? = nil
    ) {
        self.url = url
        self.format = format
        self.qualityLabel = qualityLabel
        self.width = width
        self.height = height
        self.duration = duration
        self.usedQuarkSession = usedQuarkSession
        self.savedFID = savedFID
    }
}

public enum WoggEpisodeURL {
    public enum Provider: String, Equatable, Sendable {
        case quark
        case aliyun
        case uc
    }

    public struct Parsed: Equatable, Sendable {
        public let provider: Provider
        public let shareID: String
        public let fid: String
        public let fidToken: String
        public let pdirFID: String?
        public let fileName: String
        public let driveID: String?
        public let passcode: String?
    }

    public static func make(shareID: String, fid: String, fidToken: String, pdirFID: String?, fileName: String) -> String {
        var components = URLComponents()
        components.scheme = "wogg"
        components.host = Provider.quark.rawValue
        components.path = "/\(shareID)/\(fid)"
        var items = [URLQueryItem(name: "token", value: fidToken)]
        if let pdirFID, !pdirFID.isEmpty { items.append(URLQueryItem(name: "pdir", value: pdirFID)) }
        items.append(URLQueryItem(name: "name", value: fileName))
        components.queryItems = items
        return components.string ?? "wogg://quark/\(shareID)/\(fid)"
    }

    public static func makeAliyun(
        shareID: String,
        fileID: String,
        driveID: String,
        fileName: String,
        passcode: String = ""
    ) -> String {
        var components = URLComponents()
        components.scheme = "wogg"
        components.host = Provider.aliyun.rawValue
        components.path = "/\(shareID)/\(fileID)"
        var items = [URLQueryItem(name: "name", value: fileName)]
        if !driveID.isEmpty { items.append(URLQueryItem(name: "drive", value: driveID)) }
        if !passcode.isEmpty { items.append(URLQueryItem(name: "pwd", value: passcode)) }
        components.queryItems = items
        return components.string ?? "wogg://aliyun/\(shareID)/\(fileID)"
    }

    public static func makeUC(
        shareID: String,
        fid: String,
        fidToken: String,
        pdirFID: String?,
        fileName: String,
        passcode: String = ""
    ) -> String {
        var components = URLComponents()
        components.scheme = "wogg"
        components.host = Provider.uc.rawValue
        components.path = "/\(shareID)/\(fid)"
        var items = [URLQueryItem(name: "token", value: fidToken)]
        if let pdirFID, !pdirFID.isEmpty { items.append(URLQueryItem(name: "pdir", value: pdirFID)) }
        items.append(URLQueryItem(name: "name", value: fileName))
        if !passcode.isEmpty { items.append(URLQueryItem(name: "pwd", value: passcode)) }
        components.queryItems = items
        return components.string ?? "wogg://uc/\(shareID)/\(fid)"
    }

    public static func parse(_ raw: String) -> Parsed? {
        guard let components = URLComponents(string: raw),
              components.scheme?.lowercased() == "wogg",
              let host = components.host?.lowercased(),
              let provider = Provider(rawValue: host) else { return nil }
        let parts = components.path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard parts.count >= 2 else { return nil }
        let items = components.queryItems ?? []
        let token = items.first(where: { $0.name == "token" })?.value ?? ""
        let pdir = items.first(where: { $0.name == "pdir" })?.value
        let name = items.first(where: { $0.name == "name" })?.value ?? ""
        let drive = items.first(where: { $0.name == "drive" })?.value
        let passcode = items.first(where: { $0.name == "pwd" || $0.name == "passcode" })?.value
        if (provider == .quark || provider == .uc), token.isEmpty { return nil }
        return Parsed(
            provider: provider,
            shareID: parts[0],
            fid: parts[1],
            fidToken: token,
            pdirFID: pdir,
            fileName: name,
            driveID: drive,
            passcode: passcode
        )
    }
}

// MARK: - HTML parser

public enum WoggHTMLParser {
    public static func parseSearch(html: String, baseURL: URL) -> [CMSVideoSummary] {
        let ns = html as NSString
        let marker = "<div class=\"module-search-item\">"
        var ranges: [NSRange] = []
        var searchStart = 0
        while searchStart < ns.length {
            let range = ns.range(of: marker, options: [], range: NSRange(location: searchStart, length: ns.length - searchStart))
            if range.location == NSNotFound { break }
            ranges.append(range)
            searchStart = range.location + range.length
        }
        guard !ranges.isEmpty else { return [] }
        var results: [CMSVideoSummary] = []
        var seen = Set<String>()
        for (index, range) in ranges.enumerated() {
            let end = index + 1 < ranges.count ? ranges[index + 1].location : min(ns.length, range.location + 20_000)
            let block = ns.substring(with: NSRange(location: range.location, length: max(0, end - range.location)))
            guard let id = firstCapture("/voddetail/(\\d+)\\.html", in: block), seen.insert(id).inserted else { continue }
            let title = valueAttributePatterns([
                "<h3>\\s*<a[^>]*title=\"([^\"]*)\"",
                "<h3>.*?<a[^>]*>([^<]+)</a>",
                "<a[^>]*class=\"video-serial\"[^>]*>(.*?)</a>"
            ], in: block)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "影片 \(id)"
            let poster = imageURL(in: block)
            let remarks = firstCapture("<a[^>]*class=\"video-serial\"[^>]*>(.*?)</a>", in: block).map { decode($0).trimmingCharacters(in: .whitespacesAndNewlines) }
            let typeName = firstCapture("<a[^>]*href=\"/vodtype/\\d+\\.html\"[^>]*title=\"([^\"]*)\"", in: block).map { decode($0).trimmingCharacters(in: .whitespacesAndNewlines) }
            let year = firstCapture("/vodsearch/-------------((?:19|20)\\d{2})\\.html", in: block)
                ?? firstCapture(">\\s*((?:19|20)\\d{2})\\s*<", in: block)
            results.append(CMSVideoSummary(
                id: id,
                name: title,
                posterURL: poster.flatMap(URL.init(string:)),
                remarks: remarks?.isEmpty == false ? remarks : nil,
                year: year,
                typeName: typeName?.isEmpty == false ? typeName : nil,
                categoryId: nil
            ))
        }
        return results
    }

    public static func parseDetail(html: String, baseURL: URL, videoID: String) throws -> WoggRawDetail {
        guard let titleRaw = firstCapture("<h1[^>]*class=\"page-title\"[^>]*>(.*?)</h1>", in: html) else {
            throw CMSError.invalidResponse("玩偶哥哥详情页缺少影片标题")
        }
        let title = HTMLText.plain(titleRaw)
        guard !title.isEmpty else {
            throw CMSError.emptyDetail("玩偶哥哥详情页没有可识别的影片标题")
        }
        let coverBlock: String
        if let range = html.range(of: "<div class=\"video-cover\">") {
            let tail = String(html[range.lowerBound...].prefix(6000))
            coverBlock = tail
        } else {
            coverBlock = String(html.prefix(20_000))
        }
        let poster = imageURL(in: coverBlock)
        let typeName = firstCapture("<a[^>]*href=\"/vodtype/\\d+\\.html\"[^>]*title=\"([^\"]*)\"", in: html).map { decode($0) }
        let year = firstCapture("年代：</span>.*?<a[^>]*>\\s*((?:19|20)\\d{2})\\s*</a>", in: html)
            ?? firstCapture("/vodsearch/-------------((?:19|20)\\d{2})\\.html", in: html)
        let area = firstCapture("<span class=\"video-info-itemtitle\">地区：</span>.*?<a[^>]*>(.*?)</a>", in: html).map { HTMLText.plain($0) }
            ?? parseAuxArea(html)
        let remarks = firstCapture("集数：</span>\\s*<div[^>]*>(.*?)</div>", in: html).map { HTMLText.plain($0) }
        let director = parseActors(label: "导演", html: html)
        let actors = parseActors(label: "主演", html: html)
        let content = parseSynopsis(html: html)
        let links = parseCloudLinks(html: html)

        let summary = CMSVideoSummary(
            id: videoID,
            name: title,
            posterURL: poster.flatMap(URL.init(string:)),
            remarks: remarks?.isEmpty == false ? remarks : nil,
            year: year,
            typeName: typeName?.isEmpty == false ? typeName : nil,
            categoryId: nil
        )
        return WoggRawDetail(
            summary: summary,
            content: content,
            director: director,
            actors: actors,
            area: area,
            language: nil,
            score: nil,
            updatedAt: nil,
            cloudLinks: links
        )
    }

    public static func parseCloudLinks(html: String) -> [WoggCloudLink] {
        var rawURLs: [String] = []
        let clipboardMatches = allCaptures("data-clipboard-text=\"([^\"]+)\"", in: html)
        rawURLs.append(contentsOf: clipboardMatches)
        if rawURLs.isEmpty {
            rawURLs.append(contentsOf: allCaptures("href=\"(https://pan\\.[^\"]+)\"", in: html))
        }
        var results: [WoggCloudLink] = []
        var seen = Set<String>()
        for raw in rawURLs {
            let decoded = decode(raw).trimmingCharacters(in: .whitespacesAndNewlines)
            guard decoded.lowercased().hasPrefix("http"), seen.insert(decoded).inserted else { continue }
            guard let url = URL(string: decoded), let host = url.host?.lowercased() else { continue }
            let provider: String
            if host.contains("quark.cn") { provider = "夸克网盘" }
            else if host.contains("baidu.com") { provider = "百度网盘" }
            else if host.contains("aliyundrive.com") || host.contains("alipan.com") { provider = "阿里云盘" }
            else if host.contains("uc.cn") { provider = "UC网盘" }
            else { provider = host }
            var shareID: String?
            if let match = firstCapture("/s/([A-Za-z0-9]+)", in: url.path) {
                shareID = match
            }
            let queryItems = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let passcode = queryItems.first { item in
                let key = item.name.lowercased()
                return key == "pwd" || key == "passcode" || key == "code"
            }?.value
            let linkID = "\(provider)|\(shareID ?? decoded)|\(results.count)"
            results.append(WoggCloudLink(
                id: linkID,
                provider: provider,
                urlString: decoded,
                title: "",
                shareID: shareID,
                passcode: passcode
            ))
        }
        return results
    }

    // MARK: Parsing helpers

    private static func parseSynopsis(html: String) -> String? {
        for cls in ["sqjj_a", "zkjj_a"] {
            if let raw = firstCapture("<p[^>]*class=\"\(cls)\"[^>]*>(.*?)</p>", in: html) {
                var text = HTMLText.plain(raw, preservingLineBreaks: true)
                text = text.replacingOccurrences(of: "[收起部分]", with: "")
                text = text.replacingOccurrences(of: "[展开全部]", with: "")
                text = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty { return text }
            }
        }
        return nil
    }

    private static func parseActors(label: String, html: String) -> String? {
        let pattern = ">\\s*\(NSRegularExpression.escapedPattern(for: label))：</span>(.*?)(?=<div class=\"video-info-items\"|</div></div></div>)"
        guard let raw = firstCapture(pattern, in: html) else { return nil }
        let names = allCaptures("<a[^>]*>(.*?)</a>", in: raw)
            .map { HTMLText.plain($0) }
            .filter { !$0.isEmpty }
        if !names.isEmpty { return names.joined(separator: " / ") }
        let plain = HTMLText.plain(raw)
            .replacingOccurrences(of: "：", with: "")
            .trimmingCharacters(in: CharacterSet(charactersIn: " /"))
        return plain.isEmpty ? nil : plain
    }

    private static func parseAuxArea(_ html: String) -> String? {
        guard let raw = firstCapture("<div class=\"video-info-aux\">(.*?)</div>", in: html) else { return nil }
        let anchors = allCaptures("<a[^>]*>(.*?)</a>", in: raw).map { HTMLText.plain($0) }
        let known = ["中国大陆", "中国香港", "中国台湾", "美国", "日本", "韩国", "英国", "泰国", "其他"]
        for anchor in anchors {
            if known.contains(where: { anchor.contains($0) }) { return anchor }
        }
        return nil
    }

    private static func imageURL(in text: String) -> String? {
        if let raw = firstCapture("<img[^>]+(?:data-src|data-original)=\"([^\"]+)\"", in: text) {
            let decoded = decode(raw)
            if decoded.lowercased().hasPrefix("http") { return decoded }
        }
        if let raw = firstCapture("<img[^>]+src=\"([^\"]+)\"", in: text) {
            let decoded = decode(raw)
            if decoded.lowercased().hasPrefix("http") { return decoded }
        }
        return nil
    }

    private static func decode(_ raw: String) -> String {
        return HTMLText.plain(raw).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func valueAttributePatterns(_ patterns: [String], in text: String) -> String? {
        for pattern in patterns {
            if let raw = firstCapture(pattern, in: text) {
                let plain = HTMLText.plain(raw)
                if !plain.isEmpty { return plain }
            }
        }
        return nil
    }

    private static func firstCapture(_ pattern: String, in text: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .dotMatchesLineSeparators]) else {
            return nil
        }
        let ns = text as NSString
        guard let match = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)), match.numberOfRanges > 1 else {
            return nil
        }
        let range = match.range(at: 1)
        guard range.location != NSNotFound else { return nil }
        return ns.substring(with: range)
    }

    private static func allCaptures(_ pattern: String, in text: String) -> [String] {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .dotMatchesLineSeparators]) else {
            return []
        }
        let ns = text as NSString
        return regex.matches(in: text, range: NSRange(location: 0, length: ns.length)).compactMap { match in
            guard match.numberOfRanges > 1, match.range(at: 1).location != NSNotFound else { return nil }
            return ns.substring(with: match.range(at: 1))
        }
    }
}

// MARK: - Wogg site + cloud resolver

public struct WoggClient: Sendable {
    public let baseURL: URL
    public let httpClient: any HTTPClient
    public let quark: QuarkClient
    public let aliyun: AliyunClient
    public let uc: UCClient

    static let browserUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36"

    public init(
        httpClient: (any HTTPClient)? = nil,
        baseURL: URL = URL(string: "https://www.wogg.net")!
    ) {
        self.baseURL = baseURL
        let htmlClient = httpClient ?? URLSessionHTTPClient(session: Self.makeHTMLSession())
        let cloudClient = httpClient ?? URLSessionHTTPClient()
        self.httpClient = htmlClient
        self.quark = QuarkClient(httpClient: cloudClient)
        self.aliyun = AliyunClient(httpClient: cloudClient)
        self.uc = UCClient(httpClient: cloudClient)
    }

    /// Wogg's anti-bot page is triggered when a browser receives its
    /// server-issued session cookie back; a fresh cookie-less request returns
    /// the normal HTML. Keep site HTML requests isolated from any cookie jar.
    private static func makeHTMLSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 45
        configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        configuration.httpShouldSetCookies = false
        configuration.httpCookieAcceptPolicy = .never
        configuration.httpAdditionalHeaders = [
            "User-Agent": "MacBox/0.1 (macOS; local prototype)",
            "Accept": "application/json, text/plain, */*"
        ]
        return URLSession(configuration: configuration)
    }

    public func search(keyword: String) async throws -> CMSPage {
        let trimmed = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw CMSError.invalidKeyword }
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        components?.path = "/vodsearch/-------------.html"
        components?.queryItems = [URLQueryItem(name: "wd", value: trimmed)]
        guard let url = components?.url else { throw CMSError.invalidURL("无法构造玩偶哥哥搜索地址") }
        let html = try await fetchHTML(url: url)
        let items = WoggHTMLParser.parseSearch(html: html, baseURL: baseURL)
        if items.isEmpty {
            let hasSearchMarker = html.contains("search-stat") || html.contains("mac_total") || html.contains("<title>搜索结果")
            guard hasSearchMarker else {
                if html.contains("lang=\"en\"") && html.count < 4000 {
                    throw CMSError.invalidResponse("玩偶哥哥站点触发了访问校验，请稍后重试搜索")
                }
                throw CMSError.invalidResponse("玩偶哥哥搜索页面未返回可识别的结果结构 [\(trimmed)]")
            }
        }
        return CMSPage(items: items, page: 1, pageCount: 1, total: nil, limit: nil)
    }

    public func fetchRawDetail(videoID: String) async throws -> WoggRawDetail {
        let id = videoID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else { throw CMSError.invalidVideoID }
        guard id.range(of: "^[0-9]+$", options: .regularExpression) != nil else {
            throw CMSError.invalidVideoID
        }
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        components?.path = "/voddetail/\(id).html"
        guard let url = components?.url else { throw CMSError.invalidURL("无法构造玩偶哥哥详情地址") }
        let html = try await fetchHTML(url: url)
        return try WoggHTMLParser.parseDetail(html: html, baseURL: baseURL, videoID: id)
    }

    public func fetchDetail(videoID: String) async throws -> CMSVideoDetail {
        let raw = try await fetchRawDetail(videoID: videoID)
        let providers: [(kind: CloudDriveProviderKind, client: any CloudDriveShareProvider)] = [
            (.quark, quark),
            (.aliyun, aliyun),
            (.uc, uc)
        ]
        var sources: [CMSPlaySource] = []
        var failures: [String] = []
        for (kind, client) in providers {
            let links = raw.cloudLinks.filter {
                $0.provider == kind.linkProviderName && $0.shareID != nil
            }
            for link in links {
                guard let shareID = link.shareID else { continue }
                do {
                    let listing = try await client.loadShareListing(
                        shareID: shareID,
                        passcode: link.passcode ?? ""
                    )
                    guard !listing.files.isEmpty else {
                        failures.append("\(kind.displayName) \(shareID)：分享中没有可识别的视频文件")
                        continue
                    }
                    let episodes = makeEpisodes(
                        from: listing,
                        shareID: shareID,
                        passcode: link.passcode ?? ""
                    )
                    guard !episodes.isEmpty else { continue }
                    let sourceName = "\(kind.displayName) · \(listing.title)"
                    sources.append(CMSPlaySource(id: sources.count, name: sourceName, episodes: episodes))
                } catch is CancellationError {
                    throw CancellationError()
                } catch {
                    failures.append("\(kind.displayName) \(shareID)：\(error.localizedDescription)")
                }
            }
        }
        if sources.isEmpty {
            let supportedLinks = raw.cloudLinks.filter { link in
                link.shareID != nil && CloudDriveProviderKind.allCases.contains {
                    $0.linkProviderName == link.provider
                }
            }
            if supportedLinks.isEmpty, !raw.cloudLinks.isEmpty {
                let providers = Set(raw.cloudLinks.map(\.provider)).sorted().joined(separator: "、")
                throw CMSError.emptyDetail("该影片仅提供暂不支持的网盘链接：\(providers)；当前版本支持夸克网盘、阿里云盘与UC网盘公开分享")
            }
            if !supportedLinks.isEmpty, let first = failures.first {
                throw CMSError.emptyDetail("未能解析云盘分享：\(first)")
            }
        }
        return CMSVideoDetail(
            summary: raw.summary,
            content: raw.content,
            director: raw.director,
            actors: raw.actors,
            area: raw.area,
            language: raw.language,
            score: raw.score,
            updatedAt: raw.updatedAt,
            playSources: sources
        )
    }

    private func makeEpisodes(
        from listing: CloudDriveShareListing,
        shareID: String,
        passcode: String
    ) -> [CMSEpisode] {
        var usedTitles: [String: Int] = [:]
        var episodes: [CMSEpisode] = []
        for file in listing.files.sorted(by: { $0.relativePath.localizedStandardCompare($1.relativePath) == .orderedAscending }) {
            let baseTitle = (file.fileName as NSString).deletingPathExtension
            let title: String
            let count = (usedTitles[baseTitle] ?? 0) + 1
            usedTitles[baseTitle] = count
            if count > 1 {
                let folder = ((file.relativePath as NSString).deletingLastPathComponent as NSString).lastPathComponent
                title = folder.isEmpty ? "\(baseTitle) (\(count))" : "\(baseTitle) · \(folder)"
            } else {
                title = baseTitle
            }
            let rawURL: String
            switch file.provider {
            case .quark:
                rawURL = WoggEpisodeURL.make(
                    shareID: shareID,
                    fid: file.fileID,
                    fidToken: file.fileToken ?? "",
                    pdirFID: file.parentID,
                    fileName: file.fileName
                )
            case .uc:
                rawURL = WoggEpisodeURL.makeUC(
                    shareID: shareID,
                    fid: file.fileID,
                    fidToken: file.fileToken ?? "",
                    pdirFID: file.parentID,
                    fileName: file.fileName,
                    passcode: passcode
                )
            case .aliyun:
                rawURL = WoggEpisodeURL.makeAliyun(
                    shareID: shareID,
                    fileID: file.fileID,
                    driveID: file.driveID ?? "",
                    fileName: file.fileName,
                    passcode: passcode
                )
            }
            episodes.append(CMSEpisode(id: episodes.count, title: title, rawURL: rawURL))
        }
        return episodes
    }

    public func resolvePlaybackURL(for episode: CMSEpisode, credentials: QuarkCredentials? = nil) async throws -> WoggResolvedPlayback {
        guard let parsed = WoggEpisodeURL.parse(episode.rawURL) else {
            throw CMSError.invalidResponse("无法识别的云盘选集地址")
        }
        let provider: any CloudDriveShareProvider
        let file: CloudDriveShareFile
        let options: CloudDrivePlaybackOptions
        switch parsed.provider {
        case .quark:
            provider = quark
            file = CloudDriveShareFile(
                provider: .quark,
                fileID: parsed.fid,
                fileName: parsed.fileName,
                isDirectory: false,
                isVideo: true,
                size: nil,
                relativePath: parsed.fileName,
                parentID: parsed.pdirFID,
                fileToken: parsed.fidToken
            )
            options = CloudDrivePlaybackOptions(cookie: credentials?.cookie)
        case .aliyun:
            guard let driveID = parsed.driveID, !driveID.isEmpty else {
                throw AliyunError.invalidResponse("阿里云盘选集缺少 drive 标识")
            }
            provider = aliyun
            file = CloudDriveShareFile(
                provider: .aliyun,
                fileID: parsed.fid,
                fileName: parsed.fileName,
                isDirectory: false,
                isVideo: true,
                size: nil,
                relativePath: parsed.fileName,
                driveID: driveID
            )
            options = CloudDrivePlaybackOptions()
        case .uc:
            provider = uc
            file = CloudDriveShareFile(
                provider: .uc,
                fileID: parsed.fid,
                fileName: parsed.fileName,
                isDirectory: false,
                isVideo: true,
                size: nil,
                relativePath: parsed.fileName,
                parentID: parsed.pdirFID,
                fileToken: parsed.fidToken
            )
            options = CloudDrivePlaybackOptions()
        }
        let info = try await provider.playbackInfo(
            for: file,
            shareID: parsed.shareID,
            passcode: parsed.passcode ?? "",
            options: options
        )
        let format = Self.mediaFormat(for: info)
        let quality: String
        if !info.qualityLabel.isEmpty {
            quality = info.qualityLabel
        } else if let width = info.width, let height = info.height {
            quality = "\(width)×\(height)"
        } else if parsed.provider == .aliyun {
            quality = "阿里云盘在线播放"
        } else {
            quality = "云盘在线播放"
        }
        return WoggResolvedPlayback(
            url: info.url,
            format: format,
            qualityLabel: quality,
            width: info.width,
            height: info.height,
            duration: info.duration,
            usedQuarkSession: parsed.provider == .quark
                ? (credentials.map { !$0.cookie.isEmpty } ?? false)
                : false,
            savedFID: nil
        )
    }

    private static func mediaFormat(for info: CloudDrivePlaybackInfo) -> MediaFormat {
        let format = info.format.lowercased()
        let ext = info.url.pathExtension.lowercased()
        if format.contains("m3u8") || ext == "m3u8" {
            return .m3u8
        }
        if format.contains("mp4") || format.contains("mov") || ["mp4", "m4v", "mov"].contains(ext) {
            return .mp4
        }
        return MediaURLResolver.classify(info.url.absoluteString)
    }

    /// Official full-playback path for a shared file when the public preview
    /// is limited: save the single episode into the signed-in user's Quark
    /// drive (explicit consent required; this is a write that uses quota), poll
    /// the save task, then ask Quark for the own-drive transcoded play address.
    /// Returns `savedFID` so callers can clean it up afterwards.
    public func resolveFullPlaybackURL(
        for episode: CMSEpisode,
        credentials: QuarkCredentials,
        toPdirFID: String = "0"
    ) async throws -> WoggResolvedPlayback {
        guard !credentials.cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        guard let parsed = WoggEpisodeURL.parse(episode.rawURL), parsed.provider == .quark else {
            throw CMSError.invalidResponse("无法识别的夸克云盘选集地址")
        }
        let info = try await quark.getShareToken(shareID: parsed.shareID)
        let freshToken = try await quark.freshShareFileToken(
            shareID: parsed.shareID,
            stoken: info.stoken,
            fid: parsed.fid,
            pdirFID: parsed.pdirFID
        )
        let taskID = try await quark.saveShareFile(
            shareID: parsed.shareID,
            stoken: info.stoken,
            fid: parsed.fid,
            fidToken: freshToken,
            cookie: credentials.cookie,
            toPdirFID: toPdirFID
        )
        let state = try await quark.waitForSaveTask(taskID: taskID, cookie: credentials.cookie)
        guard let savedFID = state.savedFIDs.first, !savedFID.isEmpty else {
            throw QuarkError.invalidResponse("转存完成但未返回网盘文件 ID，无法获取播放地址")
        }
        let playback = try await quark.playProjectVideo(fid: savedFID, cookie: credentials.cookie)
        let format = Self.mediaFormat(for: playback)
        let quality: String
        if !playback.qualityLabel.isEmpty {
            quality = playback.qualityLabel
        } else if let width = playback.width, let height = playback.height {
            quality = "\(width)×\(height)"
        } else {
            quality = "夸克网盘转存播放"
        }
        return WoggResolvedPlayback(
            url: playback.url,
            format: format,
            qualityLabel: quality,
            width: playback.width,
            height: playback.height,
            duration: playback.duration,
            usedQuarkSession: true,
            savedFID: savedFID
        )
    }

    private static func mediaFormat(for info: QuarkPlaybackInfo) -> MediaFormat {
        let format = info.format.lowercased()
        if format.contains("m3u8") || info.url.pathExtension.lowercased() == "m3u8" {
            return .m3u8
        }
        if format.contains("mp4") || format.contains("mov") || ["mp4", "m4v", "mov"].contains(info.url.pathExtension.lowercased()) {
            return .mp4
        }
        return MediaURLResolver.classify(info.url.absoluteString)
    }

    private func fetchHTML(url: URL) async throws -> String {
        var request = HTTPRequestFactory.request(url: url, timeout: 30)
        request.setValue(Self.browserUA, forHTTPHeaderField: "User-Agent")
        request.setValue("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", forHTTPHeaderField: "Accept")
        request.setValue("zh-CN,zh;q=0.9", forHTTPHeaderField: "Accept-Language")
        request.setValue(baseURL.absoluteString + "/", forHTTPHeaderField: "Referer")
        let (data, response): (Data, HTTPURLResponse)
        do {
            (data, response) = try await httpClient.send(request)
        } catch let error as CMSError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw CMSError.network(error.localizedDescription)
        }
        guard (200..<300).contains(response.statusCode) else {
            throw CMSError.httpStatus(response.statusCode)
        }
        guard let html = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .unicode) else {
            throw CMSError.invalidResponse("玩偶哥哥页面不是有效的文本")
        }
        return html
    }
}
