import Foundation

// Live real-source probe used by scripts/real_source_matrix.py.
// It deliberately goes through MacBoxCore's own HTTPRequestFactory,
// URLSessionHTTPClient, TVBoxConfigParser and CMSClient so the matrix reflects
// the exact fetch/decode/CMS path used by the macOS app.

struct ProbeCandidate {
    let id: String
    let url: String
}

struct MediaProbe: Codable {
    var format: String
    var playable: Bool
    var rawURL: String
    var headStatus: Int?
    var contentType: String?
    var contentLength: String?
    var status: Int?
    var bytes: Int?
    var startsWithEXTM3U: Bool?
    var error: String?
}

struct SiteSampleProbe: Codable {
    var siteKey: String
    var siteName: String
    var baseURL: String
    var categories: String
    var categoryCount: Int?
    var list: String
    var listCount: Int?
    var search2026: String
    var searchCount: Int?
    var detail: String
    var detailTitle: String?
    var playSourceCount: Int?
    var episodeCount: Int?
    var media: MediaProbe?
}

struct SpecialSite: Codable {
    var key: String
    var name: String
    var type: String?
    var api: String
    var jar: String?
    var ext: String?
    var compatibilityCode: String?
    var compatibilityMessage: String?
}

struct CandidateResult: Codable {
    var id: String
    var url: String
    var httpStatus: Int?
    var finalURL: String?
    var contentType: String?
    var bytes: Int?
    var magicHex: String?
    var wrappedImageBase64: Bool?
    var fetchError: String?
    var parseError: String?
    var siteCount: Int?
    var typeCounts: [String: Int]?
    var supportedCount: Int?
    var unsupportedCount: Int?
    var unsupportedKinds: [String: Int]?
    var unsupportedCodes: [String: Int]?
    var jsRuleSiteCount: Int?
    var jsRuleSiteSamples: [String]?
    var specialSites: [SpecialSite]?
    var supportedSamples: [SiteSampleProbe]?
    var technicalNote: String?
}

struct MatrixReport: Codable {
    var generatedAt: String
    var userAgent: String
    var candidates: [CandidateResult]
}

func hexPrefix(_ data: Data, count: Int = 8) -> String {
    data.prefix(count).map { String(format: "%02X", $0) }.joined()
}

func errorText(_ error: Error) -> String {
    if let cms = error as? CMSError {
        return cms.errorDescription ?? "\(cms)"
    }
    return error.localizedDescription
}

func probeMedia(_ rawURL: String, client: URLSessionHTTPClient) async -> MediaProbe {
    let format = MediaURLResolver.classify(rawURL)
    var probe = MediaProbe(
        format: format.badgeText,
        playable: format.isPlayable,
        rawURL: rawURL,
        headStatus: nil,
        contentType: nil,
        contentLength: nil,
        status: nil,
        bytes: nil,
        startsWithEXTM3U: nil,
        error: nil
    )
    guard format.isPlayable, let url = URL(string: rawURL) else {
        if case .unsupported(let reason) = format {
            probe.error = reason
        } else {
            probe.error = "播放地址无效"
        }
        return probe
    }

    // HEAD first for every media URL: verifies reachability without downloading video bytes.
    do {
        var head = HTTPRequestFactory.request(url: url, timeout: 15)
        head.httpMethod = "HEAD"
        let (_, http) = try await client.send(head)
        probe.headStatus = http.statusCode
        probe.contentType = http.value(forHTTPHeaderField: "Content-Type")
        probe.contentLength = http.value(forHTTPHeaderField: "Content-Length")
    } catch {
        probe.error = "HEAD: \(errorText(error))"
        return probe
    }

    // Small HLS playlist text is safe to fetch for validation; never fetch MP4/video bodies.
    if case .m3u8 = format {
        do {
            var get = HTTPRequestFactory.request(url: url, timeout: 15)
            get.setValue("application/vnd.apple.mpegurl, text/plain, */*", forHTTPHeaderField: "Accept")
            let (data, http) = try await client.send(get)
            probe.status = http.statusCode
            probe.bytes = data.count
            if probe.contentType == nil {
                probe.contentType = http.value(forHTTPHeaderField: "Content-Type")
            }
            let text = String(decoding: data.prefix(512), as: UTF8.self)
            probe.startsWithEXTM3U = text.contains("#EXTM3U")
        } catch {
            probe.error = "GET playlist: \(errorText(error))"
        }
    }
    return probe
}

func probeCMSSite(_ site: TVBoxSite, baseURL: URL, client: URLSessionHTTPClient) async -> SiteSampleProbe {
    let cms = CMSClient(httpClient: client)
    var sample = SiteSampleProbe(
        siteKey: site.key,
        siteName: site.name,
        baseURL: baseURL.absoluteString,
        categories: "未尝试",
        categoryCount: nil,
        list: "未尝试",
        listCount: nil,
        search2026: "未尝试",
        searchCount: nil,
        detail: "未尝试",
        detailTitle: nil,
        playSourceCount: nil,
        episodeCount: nil,
        media: nil
    )

    var reachable = false
    do {
        let categories = try await cms.fetchCategories(baseURL: baseURL)
        sample.categories = "ok"
        sample.categoryCount = categories.count
        reachable = true
    } catch {
        sample.categories = "失败：\(errorText(error))"
    }

    var firstID: String?
    var firstTitle: String?
    do {
        let page = try await cms.fetchVideos(baseURL: baseURL, categoryId: nil, page: 1)
        sample.list = "ok"
        sample.listCount = page.items.count
        if let first = page.items.first {
            firstID = first.id
            firstTitle = first.name
        }
        reachable = true
    } catch {
        sample.list = "失败：\(errorText(error))"
    }

    if reachable {
        do {
            let page = try await cms.search(baseURL: baseURL, keyword: "2026", page: 1)
            sample.search2026 = "ok"
            sample.searchCount = page.items.count
            if let first = page.items.first {
                firstID = first.id
                firstTitle = first.name
            }
        } catch {
            sample.search2026 = "失败：\(errorText(error))"
        }
    }

    guard reachable, let videoID = firstID else {
        sample.detail = "跳过：站点无列表响应或列表为空"
        return sample
    }

    do {
        let detail = try await cms.fetchDetail(baseURL: baseURL, videoID: videoID)
        sample.detail = "ok"
        sample.detailTitle = detail.summary.name.isEmpty ? firstTitle : detail.summary.name
        sample.playSourceCount = detail.playSources.count
        sample.episodeCount = detail.playSources.reduce(0) { $0 + $1.episodes.count }
        if let source = detail.playSources.first(where: { source in
            source.episodes.contains(where: { $0.mediaFormat.isPlayable })
        }) {
            if let episode = source.episodes.first(where: { $0.mediaFormat.isPlayable }) {
                sample.media = await probeMedia(episode.rawURL, client: client)
            }
        } else if let source = detail.playSources.first, let episode = source.episodes.first {
            sample.media = await probeMedia(episode.rawURL, client: client)
        } else {
            sample.media = MediaProbe(
                format: "无",
                playable: false,
                rawURL: "",
                headStatus: nil,
                contentType: nil,
                contentLength: nil,
                status: nil,
                bytes: nil,
                startsWithEXTM3U: nil,
                error: "详情没有可播放选集"
            )
        }
    } catch {
        sample.detail = "失败：\(errorText(error))"
    }
    return sample
}

@main
struct RealSourceProbe {
    static let candidates: [ProbeCandidate] = [
        ProbeCandidate(id: "official", url: "https://www.tvbox.org/cfg/official.json"),
        ProbeCandidate(id: "fty", url: "https://qist.wyfc.qzz.io/fty.json"),
        ProbeCandidate(id: "newwex", url: "https://9280.kstore.vip/newwex.json"),
        ProbeCandidate(id: "xiaosa", url: "https://qist.wyfc.qzz.io/xiaosa/api.json"),
        ProbeCandidate(id: "top98", url: "http://home.jundie.top:81/top98.json"),
        ProbeCandidate(id: "0821", url: "https://tv.203511.xyz/0821.json"),
        ProbeCandidate(id: "fish", url: "https://6800.kstore.vip/fish.json"),
        ProbeCandidate(id: "fantaiying", url: "http://www.饭太硬.cc/tv")
    ]

    static func probe(_ candidate: ProbeCandidate, client: URLSessionHTTPClient) async -> CandidateResult {
        var result = CandidateResult(
            id: candidate.id,
            url: candidate.url,
            httpStatus: nil,
            finalURL: nil,
            contentType: nil,
            bytes: nil,
            magicHex: nil,
            wrappedImageBase64: nil,
            fetchError: nil,
            parseError: nil,
            siteCount: nil,
            typeCounts: nil,
            supportedCount: nil,
            unsupportedCount: nil,
            unsupportedKinds: nil,
            unsupportedCodes: nil,
            jsRuleSiteCount: nil,
            jsRuleSiteSamples: nil,
            specialSites: nil,
            supportedSamples: nil,
            technicalNote: nil
        )
        guard let url = URL(string: candidate.url) else {
            result.fetchError = "URL 无效"
            return result
        }
        let request = HTTPRequestFactory.request(url: url, timeout: 25)
        let data: Data
        let http: HTTPURLResponse
        do {
            (data, http) = try await client.send(request)
        } catch {
            result.fetchError = errorText(error)
            return result
        }
        result.httpStatus = http.statusCode
        result.finalURL = http.url?.absoluteString
        result.contentType = http.value(forHTTPHeaderField: "Content-Type")
        result.bytes = data.count
        result.magicHex = hexPrefix(data)
        guard (200..<300).contains(http.statusCode) else {
            result.fetchError = "HTTP \(http.statusCode)"
            return result
        }
        guard !data.isEmpty else {
            result.fetchError = "响应体为空"
            return result
        }

        let rawLossy = String(decoding: data, as: UTF8.self)
        let hasMarker = rawLossy.range(of: "[A-Za-z0-9]{8}\\*\\*", options: .regularExpression) != nil
        let startsLikeJSON = rawLossy.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("{")
        result.wrappedImageBase64 = hasMarker && !startsLikeJSON

        let config: TVBoxConfig
        do {
            let decoded = try TVBoxConfigParser.decodeText(from: data)
            config = try TVBoxConfigParser.parse(jsonString: decoded)
        } catch {
            result.parseError = errorText(error)
            return result
        }

        result.siteCount = config.sites.count
        var typeCounts: [String: Int] = [:]
        var unsupportedKinds: [String: Int] = [:]
        var unsupportedCodes: [String: Int] = [:]
        var jsRuleSamples: [String] = []
        var jsRuleCount = 0
        var special: [SpecialSite] = []
        for site in config.sites {
            let typeKey = site.type ?? "未声明"
            typeCounts[typeKey, default: 0] += 1
            if !site.compatibility.isSupported, let reason = site.compatibility.unsupportedReason {
                unsupportedKinds[reason.kind.rawValue, default: 0] += 1
                unsupportedCodes[reason.code, default: 0] += 1
            }
            let lowerAPI = site.api.lowercased()
            if lowerAPI.contains("drpy") || lowerAPI.hasSuffix(".js") || (site.type == "3" && lowerAPI.hasPrefix("./js/")) {
                jsRuleCount += 1
                if jsRuleSamples.count < 5 {
                    jsRuleSamples.append("\(site.key)|\(site.name)|type=\(site.type ?? "")|api=\(site.api)")
                }
            }
            if site.name.contains("玩偶") || site.key.contains("玩偶") {
                special.append(SpecialSite(
                    key: site.key,
                    name: site.name,
                    type: site.type,
                    api: site.api,
                    jar: site.jar,
                    ext: site.ext,
                    compatibilityCode: site.compatibility.unsupportedReason?.code,
                    compatibilityMessage: site.compatibility.unsupportedReason?.message
                ))
            }
        }
        result.typeCounts = typeCounts
        result.supportedCount = config.supportedSites.count
        result.unsupportedCount = config.unsupportedSites.count
        result.unsupportedKinds = unsupportedKinds
        result.unsupportedCodes = unsupportedCodes
        result.jsRuleSiteCount = jsRuleCount
        result.jsRuleSiteSamples = jsRuleSamples
        if !special.isEmpty { result.specialSites = special }

        // Probe at most two type=1 CMS sites live: categories, list, search,
        // detail, episodes and short media reachability check.
        var samples: [SiteSampleProbe] = []
        for site in config.supportedSites.prefix(2) {
            if case .appleCMSJSON(let baseURL) = site.compatibility {
                samples.append(await probeCMSSite(site, baseURL: baseURL, client: client))
            }
        }
        result.supportedSamples = samples

        switch candidate.id {
        case "fantaiying":
            result.technicalNote = "项目 HTTP 客户端（User-Agent 为 MacBox/0.1）收到 HTTP 200，Content-Type 为 image/x-ms-bmp，实际字节为 JPEG（FFD8）并附带 8 位字符+**+base64 的 JSONC 配置。解码后共 49 个站点，全部 type=3；“玩偶”站点 api=csp_WoGGGuard，ext 指向 Cloud-drive，需要 TVBox spider 运行时与云盘登录，CMS JSON 层无法搜索/详情/播放。"
        default:
            if config.supportedSites.isEmpty {
                result.technicalNote = "没有 type=1 的 CMS JSON 站点；配置内站点均需 csp_/JAR/DEX/drpy JS/XML 等额外运行时，MacBox 明确标记不支持。"
            }
        }
        return result
    }

    static func main() async {
        let client = URLSessionHTTPClient()
        var results: [CandidateResult] = []
        for candidate in candidates {
            let result = await probe(candidate, client: client)
            results.append(result)
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let report = MatrixReport(
            generatedAt: formatter.string(from: Date()),
            userAgent: "MacBox/0.1 (macOS; local prototype)",
            candidates: results
        )
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        if let data = try? encoder.encode(report), let text = String(data: data, encoding: .utf8) {
            print(text)
        } else {
            fputs("failed to encode probe report\n", stderr)
            exit(1)
        }
    }
}
