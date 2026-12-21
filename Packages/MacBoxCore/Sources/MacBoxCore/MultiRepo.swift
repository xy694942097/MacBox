import Foundation

/// A single repository entry referenced by a multi-repo root config
/// ("多仓" index, e.g. FongMi / 影视仓 `urls` arrays).
public struct RepoReference: Equatable, Sendable, Identifiable {
    public var name: String
    public var rawURL: String
    public var resolvedURL: URL?

    public var id: String {
        resolvedURL?.absoluteString ?? "raw:\(rawURL)|\(name)"
    }

    public init(name: String, rawURL: String, resolvedURL: URL?) {
        self.name = name
        self.rawURL = rawURL
        self.resolvedURL = resolvedURL
    }
}

public struct RepoDirectory: Equatable, Sendable {
    public var name: String?
    public var entries: [RepoReference]
    public var warnings: [String]

    public init(name: String? = nil, entries: [RepoReference], warnings: [String] = []) {
        self.name = name
        self.entries = entries
        self.warnings = warnings
    }
}

public enum ConfigDocument: Equatable, Sendable {
    /// A regular TVBox config with `sites`.
    case config(TVBoxConfig)
    /// A multi-repo index that references child repositories.
    case directory(RepoDirectory)

    public var name: String? {
        switch self {
        case .config(let config): return config.name
        case .directory(let directory): return directory.name
        }
    }
}

public enum MultiRepoConfigError: Error, LocalizedError, Equatable, Sendable {
    case missingContent
    case invalidURL(String)
    case unsupportedScheme(String)
    case httpStatus(Int)

    public var errorDescription: String? {
        switch self {
        case .missingContent:
            return "配置内容为空"
        case .invalidURL(let raw):
            return "仓库地址无效：\(raw)"
        case .unsupportedScheme(let scheme):
            return "不支持的仓库地址协议：\(scheme)"
        case .httpStatus(let status):
            return "仓库接口返回 HTTP \(status)"
        }
    }
}

/// Parses a fetched config document as either a normal TVBox config or a
/// multi-repo directory. Supports common FongMi / 影视仓 multi-repo shapes:
///
/// - `{"urls": [{"name": "仓A", "url": "./a.json"}]}` (canonical FongMi form)
/// - `{"repos": [...]}`, `{"storeHouse": [...]}`, `{"configs": [...]}` and
///   other common container key variants
/// - string entries (`{"urls": ["https://..."]}`), name→url map objects
/// - top-level arrays of repository entries
/// - nested wrappers such as `{"data": {"urls": [...]}}`
///
/// Relative references are resolved against the parent config's URL.
public enum MultiRepoConfigParser {
    private static let containerAliases: Set<String> = [
        "urls", "repos", "repo", "repositories", "repository",
        "storehouse", "storehouses", "warehouse", "warehouses",
        "houses", "house", "sources", "configs", "configlist",
        "repolist", "list", "items", "filelist", "jsonlist",
        "sourceurls", "configurls"
    ]

    private static let urlKeys: [String] = [
        "url", "link", "address", "href", "path", "config",
        "configurl", "json", "file", "src", "value", "api", "u"
    ]

    private static let nameKeys: [String] = [
        "name", "title", "label", "desc", "description", "remark",
        "note", "group", "id", "author"
    ]

    public static func parse(data: Data, baseURL: URL? = nil) throws -> ConfigDocument {
        let text = try TVBoxConfigParser.decodeText(from: data)
        return try parse(jsonString: text, baseURL: baseURL)
    }

    public static func parse(jsonString: String, baseURL: URL? = nil) throws -> ConfigDocument {
        let cleaned = TVBoxConfigDecoder.normalize(jsonString)
        let trimmed = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw TVBoxConfigError.emptyContent }
        guard let data = trimmed.data(using: .utf8) else {
            throw TVBoxConfigError.invalidEncoding
        }
        let value: JSONValue
        do {
            value = try JSONDecoder().decode(JSONValue.self, from: data)
        } catch {
            throw TVBoxConfigError.invalidJSON(conciseJSONError(error))
        }
        return try parse(json: value, baseURL: baseURL)
    }

    public static func parse(json: JSONValue, baseURL: URL? = nil) throws -> ConfigDocument {
        if let array = json.arrayValue {
            var warnings: [String] = []
            let entries = parseEntries(array, baseURL: baseURL, warnings: &warnings)
            guard !array.isEmpty else { throw TVBoxConfigError.invalidRoot }
            if entries.isEmpty && warnings.isEmpty {
                throw TVBoxConfigError.invalidRoot
            }
            return .directory(RepoDirectory(name: nil, entries: entries, warnings: warnings))
        }

        guard let root = json.objectValue else {
            throw TVBoxConfigError.invalidRoot
        }

        // Presence of a non-empty `sites` array always means a normal config,
        // even if the file also carries extra metadata fields.
        if let sitesValue = root["sites"] {
            guard let sitesArray = sitesValue.arrayValue else {
                throw TVBoxConfigError.invalidSites
            }
            if !sitesArray.isEmpty {
                return .config(try TVBoxConfigParser.parse(json: json))
            }
            if let directory = try parseDirectoryObject(root, baseURL: baseURL) {
                return .directory(directory)
            }
            return .config(try TVBoxConfigParser.parse(json: json))
        }

        if let directory = try parseDirectoryObject(root, baseURL: baseURL) {
            return .directory(directory)
        }

        // Common wrapper keys used by some multi-repo indexes.
        for wrapperKey in ["data", "result", "payload"] {
            if let wrapper = root[wrapperKey]?.objectValue,
               let directory = try parseDirectoryObject(wrapper, baseURL: baseURL) {
                var renamed = directory
                if renamed.name == nil {
                    renamed.name = root.nonEmptyString("name")
                }
                return .directory(renamed)
            }
        }

        throw TVBoxConfigError.missingSites
    }

    private static func parseDirectoryObject(
        _ root: [String: JSONValue],
        baseURL: URL?
    ) throws -> RepoDirectory? {
        var warnings: [String] = []
        let directoryName = root.nonEmptyString("name") ?? root.nonEmptyString("title")

        // canonical / variant container keys
        var foundContainer = false
        var collected: [RepoReference] = []
        for key in root.keys.sorted() {
            let normalizedKey = normalizeKey(key)
            guard containerAliases.contains(normalizedKey),
                  let value = root[key] else { continue }
            foundContainer = true
            switch value {
            case .array(let array):
                collected.append(contentsOf: parseEntries(array, baseURL: baseURL, warnings: &warnings))
            case .string(let raw):
                if let entry = parseStringEntry(raw, index: 0, baseURL: baseURL) {
                    collected.append(entry)
                }
            case .object(let map):
                collected.append(contentsOf: parseMapEntries(map, baseURL: baseURL, warnings: &warnings))
            default:
                warnings.append("已忽略无法解析的仓库列表字段 \(key)")
            }
        }

        if foundContainer {
            if collected.isEmpty {
                warnings.append("多仓配置中没有可用的仓库条目")
            }
            return RepoDirectory(name: directoryName, entries: collected, warnings: warnings)
        }

        // Fallback: a bare map of repository name -> URL.
        if root.values.allSatisfy({ value in
            if case .string(let raw) = value { return looksLikeRepoURL(raw) }
            return false
        }), !root.isEmpty {
            let mapEntries = parseMapEntries(root, baseURL: baseURL, warnings: &warnings)
            if !mapEntries.isEmpty {
                return RepoDirectory(name: directoryName, entries: mapEntries, warnings: warnings)
            }
        }

        return nil
    }

    private static func parseMapEntries(
        _ map: [String: JSONValue],
        baseURL: URL?,
        warnings: inout [String]
    ) -> [RepoReference] {
        var result: [RepoReference] = []
        for key in map.keys.sorted() {
            guard let value = map[key] else { continue }
            if case .string(let raw) = value {
                let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { continue }
                result.append(makeEntry(name: key, rawURL: trimmed, baseURL: baseURL))
            } else if case .object(let object) = value {
                var merged = object
                if merged["name"] == nil && merged["Name"] == nil {
                    merged["name"] = .string(key)
                }
                if let entry = parseEntryObject(merged, index: result.count, baseURL: baseURL, warnings: &warnings) {
                    result.append(entry)
                }
            } else {
                continue
            }
        }
        return result
    }

    private static func parseEntries(
        _ array: [JSONValue],
        baseURL: URL?,
        warnings: inout [String]
    ) -> [RepoReference] {
        var result: [RepoReference] = []
        for (index, value) in array.enumerated() {
            switch value {
            case .string(let raw):
                if let entry = parseStringEntry(raw, index: index, baseURL: baseURL) {
                    result.append(entry)
                } else {
                    warnings.append("已忽略第 \(index + 1) 个空仓库地址")
                }
            case .object(let object):
                if let entry = parseEntryObject(object, index: index, baseURL: baseURL, warnings: &warnings) {
                    result.append(entry)
                }
            default:
                warnings.append("已忽略第 \(index + 1) 个不是字符串或对象的仓库条目")
            }
        }
        return result
    }

    private static func parseStringEntry(_ raw: String, index: Int, baseURL: URL?) -> RepoReference? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let resolved = resolveURL(trimmed, baseURL: baseURL)
        let name = resolved?.host?.isEmpty == false
            ? (resolved?.host ?? trimmed)
            : (resolved?.deletingPathExtension().lastPathComponent ?? trimmed)
        return RepoReference(name: name, rawURL: trimmed, resolvedURL: resolved)
    }

    private static func parseEntryObject(
        _ object: [String: JSONValue],
        index: Int,
        baseURL: URL?,
        warnings: inout [String]
    ) -> RepoReference? {
        let normalizedLookup = Dictionary(
            object.map { (normalizeKey($0.key), $0.value) },
            uniquingKeysWith: { first, _ in first }
        )

        var rawURL: String?
        for key in urlKeys {
            if let value = normalizedLookup[key] {
                if let string = value.looseString?.trimmingCharacters(in: .whitespacesAndNewlines), !string.isEmpty {
                    rawURL = string
                    break
                }
            }
        }

        var name: String?
        for key in nameKeys {
            if let value = normalizedLookup[key],
               let string = value.looseString?.trimmingCharacters(in: .whitespacesAndNewlines),
               !string.isEmpty {
                name = string
                break
            }
        }

        guard let rawURL else {
            warnings.append("已忽略第 \(index + 1) 个缺少 url 的仓库条目")
            return nil
        }

        let resolved = resolveURL(rawURL, baseURL: baseURL)
        if name == nil {
            if let host = resolved?.host, !host.isEmpty {
                name = host
            } else if let last = resolved?.deletingPathExtension().lastPathComponent, !last.isEmpty {
                name = last
            } else {
                name = rawURL
            }
        }
        return RepoReference(name: name ?? rawURL, rawURL: rawURL, resolvedURL: resolved)
    }

    private static func makeEntry(name: String, rawURL: String, baseURL: URL?) -> RepoReference {
        let resolved = resolveURL(rawURL, baseURL: baseURL)
        let resolvedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallback = resolved?.host?.isEmpty == false ? (resolved?.host ?? rawURL) : rawURL
        return RepoReference(
            name: resolvedName.isEmpty ? fallback : resolvedName,
            rawURL: rawURL,
            resolvedURL: resolved
        )
    }

    private static func resolveURL(_ raw: String, baseURL: URL?) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if let baseURL {
            if let url = URL(string: trimmed, relativeTo: baseURL)?.absoluteURL, url.scheme != nil {
                return url
            }
        }
        if let url = URL(string: trimmed), url.scheme != nil {
            return url
        }
        return nil
    }

    private static func normalizeKey(_ key: String) -> String {
        key.lowercased().replacingOccurrences(of: "_", with: "").replacingOccurrences(of: "-", with: "")
    }

    private static func looksLikeRepoURL(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return trimmed.hasPrefix("http://")
            || trimmed.hasPrefix("https://")
            || trimmed.hasPrefix("file://")
            || trimmed.hasPrefix("./")
            || trimmed.hasPrefix("../")
            || trimmed.hasPrefix("/")
    }

    private static func conciseJSONError(_ error: Error) -> String {
        if let decodingError = error as? DecodingError {
            switch decodingError {
            case .dataCorrupted(let context):
                return context.debugDescription
            case .keyNotFound(let key, let context):
                return "缺少字段 \(key.stringValue)（\(context.debugDescription)）"
            case .typeMismatch(_, let context):
                return context.debugDescription
            case .valueNotFound(_, let context):
                return context.debugDescription
            @unknown default:
                return decodingError.localizedDescription
            }
        }
        return error.localizedDescription
    }
}

public struct MultiRepoLoadOptions: Sendable {
    /// Root is depth 0; children are depth 1. Children deeper than `maxDepth`
    /// are rejected with a clear error instead of recursing forever.
    public var maxDepth: Int
    public var timeout: TimeInterval
    /// Allows relative/local `file://` child references for configs loaded from
    /// a local file (fixtures, local JSON imports). Remote roots keep HTTP(S)
    /// only.
    public var allowFileURLs: Bool

    public init(maxDepth: Int = 3, timeout: TimeInterval = 20, allowFileURLs: Bool = false) {
        self.maxDepth = maxDepth
        self.timeout = timeout
        self.allowFileURLs = allowFileURLs
    }
}

public struct LoadedRepoNode: Equatable, Sendable {
    public enum Content: Equatable, Sendable {
        case config(TVBoxConfig)
        case directory(RepoDirectory)
        case failed(String)
    }

    public var name: String
    public var urlString: String?
    public var depth: Int
    public var rawContent: String?
    public var content: Content
    public var children: [LoadedRepoNode]

    public init(
        name: String,
        urlString: String?,
        depth: Int,
        rawContent: String?,
        content: Content,
        children: [LoadedRepoNode] = []
    ) {
        self.name = name
        self.urlString = urlString
        self.depth = depth
        self.rawContent = rawContent
        self.content = content
        self.children = children
    }

    public var error: String? {
        if case .failed(let message) = content { return message }
        return nil
    }

    public var config: TVBoxConfig? {
        if case .config(let config) = content { return config }
        return nil
    }

    public var directory: RepoDirectory? {
        if case .directory(let directory) = content { return directory }
        return nil
    }

    public var isDirectory: Bool {
        if case .directory = content { return true }
        return false
    }
}

/// Recursively fetches child repos referenced by a multi-repo directory.
/// Failures are isolated to the failing node (never thrown for the whole
/// tree), nested references are depth-limited and cycles (A→B→A) are
/// detected via the normalized URL ancestor chain.
public struct MultiRepoLoader: Sendable {
    public let httpClient: any HTTPClient
    public let options: MultiRepoLoadOptions

    public init(httpClient: any HTTPClient, options: MultiRepoLoadOptions = MultiRepoLoadOptions()) {
        self.httpClient = httpClient
        self.options = options
    }

    public func loadChildren(
        of directory: RepoDirectory,
        baseURL: URL?,
        ancestorURLs: Set<String> = [],
        startDepth: Int = 1
    ) async -> [LoadedRepoNode] {
        var ancestors = ancestorURLs
        if let baseURL, let normalized = Self.normalizedURLString(baseURL) {
            ancestors.insert(normalized)
        }
        let session = Session(loader: self, ancestors: ancestors)
        return await session.loadChildren(of: directory, baseURL: baseURL, depth: startDepth)
    }

    public func loadNode(
        at url: URL,
        name: String? = nil,
        depth: Int = 1,
        ancestorURLs: Set<String> = []
    ) async -> LoadedRepoNode {
        let session = Session(loader: self, ancestors: ancestorURLs)
        let fallback = name ?? url.host ?? url.deletingPathExtension().lastPathComponent
        return await session.loadEntry(
            RepoReference(name: fallback, rawURL: url.absoluteString, resolvedURL: url),
            baseURL: url,
            depth: depth
        )
    }

    /// Fetches and decodes a single config document (regular config or
    /// multi-repo directory) from a remote URL. Used by add/refresh flows so
    /// multi-repo roots are not rejected as "missing sites".
    public func fetchDocument(from url: URL) async throws -> (rawContent: String, document: ConfigDocument) {
        let scheme = url.scheme?.lowercased() ?? ""
        guard scheme == "http" || scheme == "https" else {
            throw MultiRepoConfigError.unsupportedScheme(scheme.isEmpty ? "（空）" : scheme)
        }
        guard url.host?.isEmpty == false else {
            throw MultiRepoConfigError.invalidURL(url.absoluteString)
        }
        let request = HTTPRequestFactory.request(url: url, timeout: max(options.timeout, 25))
        let (data, response) = try await httpClient.send(request)
        guard (200..<300).contains(response.statusCode) else {
            throw MultiRepoConfigError.httpStatus(response.statusCode)
        }
        guard !data.isEmpty else {
            throw MultiRepoConfigError.missingContent
        }
        let raw = try TVBoxConfigParser.decodeText(from: data)
        let document = try MultiRepoConfigParser.parse(jsonString: raw, baseURL: url)
        return (raw, document)
    }

    static func normalizedURLString(_ url: URL) -> String? {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        if let scheme = components.scheme?.lowercased() { components.scheme = scheme }
        if let host = components.host?.lowercased() { components.host = host }
        components.fragment = nil
        return components.url?.absoluteString
    }

    private final class Session {
        let loader: MultiRepoLoader
        var ancestors: Set<String>
        var seen: Set<String> = []

        init(loader: MultiRepoLoader, ancestors: Set<String>) {
            self.loader = loader
            self.ancestors = ancestors
        }

        func loadChildren(
            of directory: RepoDirectory,
            baseURL: URL?,
            depth: Int
        ) async -> [LoadedRepoNode] {
            var nodes: [LoadedRepoNode] = []
            nodes.reserveCapacity(directory.entries.count)
            for entry in directory.entries {
                let node = await loadEntry(entry, baseURL: baseURL, depth: depth)
                nodes.append(node)
            }
            return nodes
        }

        func loadEntry(
            _ entry: RepoReference,
            baseURL: URL?,
            depth: Int
        ) async -> LoadedRepoNode {
            let displayName = entry.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (entry.resolvedURL?.host ?? entry.rawURL)
                : entry.name
            guard let url = entry.resolvedURL else {
                let message = entry.rawURL.isEmpty
                    ? "仓库地址为空"
                    : MultiRepoConfigError.invalidURL(entry.rawURL).localizedDescription
                return LoadedRepoNode(
                    name: displayName,
                    urlString: entry.rawURL.isEmpty ? nil : entry.rawURL,
                    depth: depth,
                    rawContent: nil,
                    content: .failed(message)
                )
            }

            guard let normalized = MultiRepoLoader.normalizedURLString(url) else {
                return failedNode(name: displayName, url: url, depth: depth, message: MultiRepoConfigError.invalidURL(url.absoluteString).localizedDescription)
            }

            if let ancestor = ancestors.first(where: { $0 == normalized }) {
                return failedNode(
                    name: displayName,
                    url: url,
                    depth: depth,
                    message: "检测到循环引用：\(ancestor == normalized ? url.absoluteString : ancestor)"
                )
            }
            if seen.contains(normalized) {
                return failedNode(
                    name: displayName,
                    url: url,
                    depth: depth,
                    message: "仓库重复引用，已跳过：\(url.absoluteString)"
                )
            }
            if depth > loader.options.maxDepth {
                return failedNode(
                    name: displayName,
                    url: url,
                    depth: depth,
                    message: "仓库嵌套超过最大深度（最多 \(loader.options.maxDepth) 层）：\(url.absoluteString)"
                )
            }

            let scheme = url.scheme?.lowercased() ?? ""
            if scheme == "file" {
                guard loader.options.allowFileURLs else {
                    return failedNode(name: displayName, url: url, depth: depth, message: "远程多仓配置不支持本地 file:// 仓库地址：\(url.absoluteString)")
                }
            } else if scheme != "http" && scheme != "https" {
                return failedNode(name: displayName, url: url, depth: depth, message: MultiRepoConfigError.unsupportedScheme(scheme.isEmpty ? "（空）" : scheme).localizedDescription)
            } else if url.host?.isEmpty != false {
                return failedNode(name: displayName, url: url, depth: depth, message: MultiRepoConfigError.invalidURL(url.absoluteString).localizedDescription)
            }

            seen.insert(normalized)

            do {
                let raw: String
                if url.isFileURL {
                    let data = try Data(contentsOf: url)
                    guard !data.isEmpty else { throw MultiRepoConfigError.missingContent }
                    raw = try TVBoxConfigParser.decodeText(from: data)
                } else {
                    let request = HTTPRequestFactory.request(url: url, timeout: loader.options.timeout)
                    let (data, response) = try await loader.httpClient.send(request)
                    guard (200..<300).contains(response.statusCode) else {
                        throw MultiRepoConfigError.httpStatus(response.statusCode)
                    }
                    guard !data.isEmpty else { throw MultiRepoConfigError.missingContent }
                    raw = try TVBoxConfigParser.decodeText(from: data)
                }

                let document = try MultiRepoConfigParser.parse(jsonString: raw, baseURL: url)
                switch document {
                case .config(let config):
                    let resolvedName = resolvedNodeName(preferred: displayName, fallback: config.name, url: url)
                    return LoadedRepoNode(
                        name: resolvedName,
                        urlString: url.absoluteString,
                        depth: depth,
                        rawContent: raw,
                        content: .config(config),
                        children: []
                    )
                case .directory(let directory):
                    let resolvedName = resolvedNodeName(preferred: displayName, fallback: directory.name, url: url)
                    var nextAncestors = ancestors
                    nextAncestors.insert(normalized)
                    let savedAncestors = ancestors
                    ancestors = nextAncestors
                    let children = await loadChildren(of: directory, baseURL: url, depth: depth + 1)
                    ancestors = savedAncestors
                    return LoadedRepoNode(
                        name: resolvedName,
                        urlString: url.absoluteString,
                        depth: depth,
                        rawContent: raw,
                        content: .directory(directory),
                        children: children
                    )
                }
            } catch {
                return failedNode(name: displayName, url: url, depth: depth, message: Self.describe(error))
            }
        }

        private func resolvedNodeName(preferred: String, fallback: String?, url: URL) -> String {
            let preferredTrimmed = preferred.trimmingCharacters(in: .whitespacesAndNewlines)
            if !preferredTrimmed.isEmpty,
               preferredTrimmed != url.host,
               preferredTrimmed != url.absoluteString {
                return preferredTrimmed
            }
            if let fallback, !fallback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return fallback.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            return preferredTrimmed.isEmpty ? url.absoluteString : preferredTrimmed
        }

        private func failedNode(name: String, url: URL, depth: Int, message: String) -> LoadedRepoNode {
            LoadedRepoNode(
                name: name,
                urlString: url.absoluteString,
                depth: depth,
                rawContent: nil,
                content: .failed(message)
            )
        }

        private static func describe(_ error: Error) -> String {
            if let localized = error as? LocalizedError, let description = localized.errorDescription, !description.isEmpty {
                return description
            }
            return error.localizedDescription
        }
    }
}

/// Deterministic UUID derived from an arbitrary stable string (used when a
/// newly discovered repo has no existing persisted record yet, so IDs remain
/// stable across refreshes of the same root config).
public enum StableID {
    public static func uuid(for key: String) -> UUID {
        var bytes = [UInt8](repeating: 0, count: 16)
        // Two independent FNV-1a 64-bit passes give a stable 128-bit digest
        // without pulling in platform hashing APIs.
        let data = Array(key.utf8)
        var h1: UInt64 = 0xcbf29ce484222325
        for byte in data {
            h1 ^= UInt64(byte)
            h1 = h1 &* 0x100000001b3
        }
        var h2: UInt64 = 0x84222325cbf29ce4
        for byte in data.reversed() {
            h2 ^= UInt64(byte)
            h2 = h2 &* 0x100000001b3
        }
        for i in 0..<8 {
            bytes[i] = UInt8((h1 >> UInt64((7 - i) * 8)) & 0xff)
            bytes[8 + i] = UInt8((h2 >> UInt64((7 - i) * 8)) & 0xff)
        }
        bytes[6] = (bytes[6] & 0x0f) | 0x50
        bytes[8] = (bytes[8] & 0x3f) | 0x80
        let uuid = uuid_t(
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        )
        return UUID(uuid: uuid)
    }
}
