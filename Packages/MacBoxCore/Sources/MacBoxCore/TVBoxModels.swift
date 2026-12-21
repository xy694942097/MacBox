import Foundation

public struct TVBoxConfig: Equatable, Sendable {
    public var name: String?
    public var author: String?
    public var sites: [TVBoxSite]
    public var parseCount: Int
    public var warnings: [String]

    public init(
        name: String? = nil,
        author: String? = nil,
        sites: [TVBoxSite],
        parseCount: Int = 0,
        warnings: [String] = []
    ) {
        self.name = name
        self.author = author
        self.sites = sites
        self.parseCount = parseCount
        self.warnings = warnings
    }

    public var supportedSites: [TVBoxSite] {
        sites.filter { $0.compatibility.isSupported }
    }

    public var unsupportedSites: [TVBoxSite] {
        sites.filter { !$0.compatibility.isSupported }
    }
}

public struct TVBoxSite: Equatable, Sendable, Identifiable {
    public var key: String
    public var name: String
    public var type: String?
    public var api: String
    public var searchable: Bool
    public var quickSearch: Bool
    public var filterable: Bool
    public var jar: String?
    public var ext: String?
    public var compatibility: SiteCompatibility

    public init(
        key: String,
        name: String,
        type: String?,
        api: String,
        searchable: Bool = true,
        quickSearch: Bool = false,
        filterable: Bool = false,
        jar: String? = nil,
        ext: String? = nil,
        compatibility: SiteCompatibility
    ) {
        self.key = key
        self.name = name
        self.type = type
        self.api = api
        self.searchable = searchable
        self.quickSearch = quickSearch
        self.filterable = filterable
        self.jar = jar
        self.ext = ext
        self.compatibility = compatibility
    }

    /// Not guaranteed unique across a config (TVBox configs occasionally repeat
    /// keys); the UI uses a composite entry identifier including the config ID.
    public var id: String {
        "\(key)|\(api)|\(name)"
    }
}

public enum SiteCompatibility: Equatable, Sendable {
    /// A site whose `type` is 1 (or an accepted CMS alias) and whose `api` is
    /// an HTTP(S) Apple CMS JSON endpoint.
    case appleCMSJSON(baseURL: URL)
    /// Targeted native implementation for 饭太硬's 玩偶哥哥 (csp_WoGGGuard):
    /// reads the public Wogg site and resolves its Quark share links through
    /// official Quark share/preview APIs without executing an Android spider.
    case woggCloud(baseURL: URL)
    /// Anything MacBox cannot execute in this prototype. The reason is shown in
    /// the UI; unsupported sites are never presented as usable.
    case unsupported(SiteUnsupportedReason)

    public var isSupported: Bool {
        switch self {
        case .appleCMSJSON, .woggCloud: return true
        case .unsupported: return false
        }
    }

    public var baseURL: URL? {
        switch self {
        case .appleCMSJSON(let url), .woggCloud(let url): return url
        case .unsupported: return nil
        }
    }

    public var unsupportedReason: SiteUnsupportedReason? {
        if case .unsupported(let reason) = self { return reason }
        return nil
    }

    /// Short label for badges in the sidebar and config manager.
    public var badgeText: String {
        switch self {
        case .appleCMSJSON: return "CMS JSON"
        case .woggCloud: return "云盘聚合"
        case .unsupported: return "不支持"
        }
    }

    /// Secondary line under a site name.
    public var summaryText: String {
        switch self {
        case .appleCMSJSON(let url):
            return "苹果 CMS JSON · \(url.host ?? url.absoluteString)"
        case .woggCloud(let url):
            return "玩偶哥哥网页 + 夸克云盘 · \(url.host ?? url.absoluteString)"
        case .unsupported(let reason):
            return "不支持 · \(reason.code)"
        }
    }
}

public enum SiteUnsupportedKind: String, Equatable, Sendable {
    case cspSpider
    case jarDexSpider
    case pythonSpider
    case xmlCMS
    case remoteSpider
    case specialParser
    case missingAPI
    case invalidAPI
    case unknownType
}

public struct SiteUnsupportedReason: Equatable, Sendable {
    public var kind: SiteUnsupportedKind
    /// Short code shown in badges, for example "csp_ 爬虫" or "JAR/DEX".
    public var code: String
    /// Complete user-facing explanation including why it cannot run.
    public var message: String

    public init(kind: SiteUnsupportedKind, code: String, message: String) {
        self.kind = kind
        self.code = code
        self.message = message
    }
}

public enum TVBoxConfigError: Error, LocalizedError, Equatable, Sendable {
    case emptyContent
    case invalidEncoding
    case invalidJSON(String)
    case invalidRoot
    case missingSites
    case invalidSites

    public var errorDescription: String? {
        switch self {
        case .emptyContent:
            return "配置内容为空"
        case .invalidEncoding:
            return "配置文件不是有效的 UTF-8 文本"
        case .invalidJSON(let detail):
            return "配置不是有效的 JSON：\(detail)"
        case .invalidRoot:
            return "配置根节点必须是 JSON 对象"
        case .missingSites:
            return "配置缺少 sites 数组，不是可识别的 TVBox 风格配置"
        case .invalidSites:
            return "配置中的 sites 字段必须是数组"
        }
    }
}
