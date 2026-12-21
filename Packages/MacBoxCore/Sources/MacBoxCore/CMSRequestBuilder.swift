import Foundation

public enum CMSURLBuilderError: Error, LocalizedError, Equatable, Sendable {
    case invalidBaseURL(String)
    case emptyKeyword
    case emptyVideoID

    public var errorDescription: String? {
        switch self {
        case .invalidBaseURL(let detail):
            return "站点接口地址无效：\(detail)"
        case .emptyKeyword:
            return "请输入搜索关键词"
        case .emptyVideoID:
            return "影片 ID 不能为空"
        }
    }
}

/// Builds Apple CMS JSON API URLs. The managed query keys (`ac`, `t`, `pg`,
/// `wd`, `ids`) are replaced so bases such as `...?ac=list` work, while extra
/// provider parameters (`at`, `from`, custom auth tokens, ...) are preserved.
public enum CMSRequestBuilder {
    private static let managedKeys: Set<String> = ["ac", "t", "pg", "wd", "ids"]

    public static func categoriesURL(baseURL: URL) throws -> URL {
        try build(baseURL: baseURL, query: [("ac", "list")])
    }

    public static func videosURL(baseURL: URL, categoryId: String?, page: Int) throws -> URL {
        var query: [(String, String)] = [("ac", "videolist")]
        if let category = categoryId?.trimmingCharacters(in: .whitespacesAndNewlines), !category.isEmpty {
            query.append(("t", category))
        }
        query.append(("pg", String(max(1, page))))
        return try build(baseURL: baseURL, query: query)
    }

    public static func searchURL(baseURL: URL, keyword: String, page: Int) throws -> URL {
        let trimmed = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw CMSURLBuilderError.emptyKeyword }
        return try build(baseURL: baseURL, query: [
            ("ac", "videolist"),
            ("wd", trimmed),
            ("pg", String(max(1, page)))
        ])
    }

    public static func detailURL(baseURL: URL, videoId: String) throws -> URL {
        let id = videoId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else { throw CMSURLBuilderError.emptyVideoID }
        return try build(baseURL: baseURL, query: [("ac", "detail"), ("ids", id)])
    }

    /// Older Apple CMS deployments ignore `ac=detail`; this legacy endpoint is
    /// used as a fallback when `ac=detail` returns an error or no episodes.
    public static func legacyDetailURL(baseURL: URL, videoId: String) throws -> URL {
        let id = videoId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else { throw CMSURLBuilderError.emptyVideoID }
        return try build(baseURL: baseURL, query: [("ac", "videolist"), ("ids", id)])
    }

    private static func build(baseURL: URL, query: [(String, String)]) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw CMSURLBuilderError.invalidBaseURL(baseURL.absoluteString)
        }
        guard let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            throw CMSURLBuilderError.invalidBaseURL("仅支持 http/https 地址")
        }
        guard let host = components.host, !host.isEmpty else {
            throw CMSURLBuilderError.invalidBaseURL("缺少主机名")
        }
        let preserved = (components.queryItems ?? []).filter { !managedKeys.contains($0.name.lowercased()) }
        components.queryItems = preserved + query.map { URLQueryItem(name: $0.0, value: $0.1) }
        components.fragment = nil
        guard let url = components.url else {
            throw CMSURLBuilderError.invalidBaseURL(baseURL.absoluteString)
        }
        return url
    }
}
