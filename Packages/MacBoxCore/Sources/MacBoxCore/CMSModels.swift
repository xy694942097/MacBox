import Foundation

public struct CMSCategory: Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }
}

public struct CMSVideoSummary: Identifiable, Equatable, Hashable, Sendable {
    public let id: String
    public let name: String
    public let posterURL: URL?
    public let remarks: String?
    public let year: String?
    public let typeName: String?
    public let categoryId: String?

    public init(
        id: String,
        name: String,
        posterURL: URL? = nil,
        remarks: String? = nil,
        year: String? = nil,
        typeName: String? = nil,
        categoryId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.posterURL = posterURL
        self.remarks = remarks
        self.year = year
        self.typeName = typeName
        self.categoryId = categoryId
    }
}

public struct CMSEpisode: Identifiable, Equatable, Hashable, Sendable {
    /// Zero-based position inside its play source.
    public let id: Int
    public let title: String
    public let rawURL: String

    public init(id: Int, title: String, rawURL: String) {
        self.id = id
        self.title = title
        self.rawURL = rawURL
    }

    public var mediaFormat: MediaFormat {
        MediaURLResolver.classify(rawURL)
    }
}

public struct CMSPlaySource: Identifiable, Equatable, Hashable, Sendable {
    /// Zero-based position inside the detail's play sources.
    public let id: Int
    public let name: String
    public let episodes: [CMSEpisode]

    public init(id: Int, name: String, episodes: [CMSEpisode]) {
        self.id = id
        self.name = name
        self.episodes = episodes
    }
}

public struct CMSVideoDetail: Equatable, Sendable {
    public let summary: CMSVideoSummary
    public let content: String?
    public let director: String?
    public let actors: String?
    public let area: String?
    public let language: String?
    public let score: String?
    public let updatedAt: String?
    public let playSources: [CMSPlaySource]

    public init(
        summary: CMSVideoSummary,
        content: String? = nil,
        director: String? = nil,
        actors: String? = nil,
        area: String? = nil,
        language: String? = nil,
        score: String? = nil,
        updatedAt: String? = nil,
        playSources: [CMSPlaySource] = []
    ) {
        self.summary = summary
        self.content = content
        self.director = director
        self.actors = actors
        self.area = area
        self.language = language
        self.score = score
        self.updatedAt = updatedAt
        self.playSources = playSources
    }
}

public struct CMSPage: Equatable, Sendable {
    public let items: [CMSVideoSummary]
    public let page: Int
    public let pageCount: Int
    public let total: Int?
    public let limit: Int?

    public init(
        items: [CMSVideoSummary],
        page: Int = 1,
        pageCount: Int = 1,
        total: Int? = nil,
        limit: Int? = nil
    ) {
        self.items = items
        self.page = page
        self.pageCount = max(page, pageCount)
        self.total = total
        self.limit = limit
    }

    public var hasMore: Bool {
        page < pageCount
    }
}

public enum CMSError: Error, LocalizedError, Equatable, Sendable {
    case invalidURL(String)
    case invalidKeyword
    case invalidVideoID
    case network(String)
    case httpStatus(Int)
    case invalidJSON(String)
    case invalidResponse(String)
    case apiError(String)
    case emptyDetail(String)

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let detail):
            return "接口地址无效：\(detail)"
        case .invalidKeyword:
            return "请输入搜索关键词"
        case .invalidVideoID:
            return "影片 ID 不能为空"
        case .network(let detail):
            return "网络请求失败：\(detail)"
        case .httpStatus(let code):
            return "服务器返回 HTTP \(code)"
        case .invalidJSON(let detail):
            return "接口返回格式错误：\(detail)"
        case .invalidResponse(let detail):
            return "接口响应无法识别：\(detail)"
        case .apiError(let message):
            return "接口返回错误：\(message)"
        case .emptyDetail(let message):
            return message
        }
    }
}

public enum MediaFormat: Equatable, Sendable {
    case mp4
    case m3u8
    case httpOther
    case unsupported(reason: String)

    public var isPlayable: Bool {
        switch self {
        case .mp4, .m3u8, .httpOther: return true
        case .unsupported: return false
        }
    }

    public var badgeText: String {
        switch self {
        case .mp4: return "MP4"
        case .m3u8: return "M3U8"
        case .httpOther: return "HTTP"
        case .unsupported: return "不支持"
        }
    }

    public var unsupportedReason: String? {
        if case .unsupported(let reason) = self { return reason }
        return nil
    }
}

public enum MediaResolveError: Error, LocalizedError, Equatable, Sendable {
    case unsupported(String)

    public var errorDescription: String? {
        switch self {
        case .unsupported(let reason): return reason
        }
    }
}

/// Classifies episode URLs and resolves playable HTTP(S) media URLs. Only
/// direct MP4-family files and M3U8 playlists are guaranteed; other HTTP(S)
/// URLs are attempted by AVPlayer, while non-HTTP schemes and known
/// unsupported containers are rejected up front with a visible reason.
public enum MediaURLResolver {
    private static let unsupportedExtensions: Set<String> = [
        "flv", "avi", "mkv", "rmvb", "rm", "wmv", "mpg", "mpeg", "ts", "m2ts", "webm", "3gp", "vob"
    ]

    public static func resolve(_ rawURL: String) -> Result<(url: URL, format: MediaFormat), MediaResolveError> {
        let trimmed = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .failure(.unsupported("缺少播放地址"))
        }
        guard let url = parseURL(trimmed) else {
            return .failure(.unsupported("播放地址不是有效的 URL"))
        }
        let format = classify(url: url)
        if case .unsupported = format {
            return .failure(.unsupported(format.unsupportedReason ?? "不支持的播放格式"))
        }
        return .success((url, format))
    }

    public static func classify(_ rawURL: String) -> MediaFormat {
        let trimmed = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return .unsupported(reason: "缺少播放地址")
        }
        guard let url = parseURL(trimmed) else {
            return .unsupported(reason: "播放地址不是有效的 URL")
        }
        return classify(url: url)
    }

    private static func classify(url: URL) -> MediaFormat {
        guard let scheme = url.scheme?.lowercased(), !scheme.isEmpty else {
            return .unsupported(reason: "播放地址缺少协议")
        }
        guard scheme == "http" || scheme == "https" else {
            return .unsupported(reason: "不支持的播放协议：\(scheme)")
        }
        guard let host = url.host, !host.isEmpty else {
            return .unsupported(reason: "播放地址缺少主机名")
        }
        _ = host
        let ext = url.pathExtension.lowercased()
        switch ext {
        case "mp4", "m4v", "mov":
            return .mp4
        case "m3u8":
            return .m3u8
        case let other where unsupportedExtensions.contains(other):
            return .unsupported(reason: "当前版本仅支持 MP4 与 M3U8，暂不支持 .\(other) 格式")
        case "html", "htm":
            return .unsupported(reason: "该线路是网页/iframe 播放页，而不是直链视频；当前版本仅支持直链 MP4 与 M3U8，请切换其他线路")
        default:
            // Extension-less CDN URLs are often redirects to MP4/M3U8; let
            // AVPlayer attempt them and surface any failure in the player UI.
            return .httpOther
        }
    }

    private static func parseURL(_ raw: String) -> URL? {
        guard let url = URL(string: raw), let scheme = url.scheme, !scheme.isEmpty else {
            return nil
        }
        if scheme.lowercased() == "http" || scheme.lowercased() == "https" {
            guard let host = url.host, !host.isEmpty else { return nil }
        }
        return url
    }
}
