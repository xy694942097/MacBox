import Foundation

public enum ConfigOrigin: Equatable, Sendable, Codable {
    case remote(url: String)
    case local(fileName: String)
    /// Configuration seeded automatically on first launch from the app bundle
    /// or a test-provided path (`MACBOX_AUTO_CONFIG_PATH`).
    case bundled(fileName: String)

    public var displaySource: String {
        switch self {
        case .remote(let url): return url
        case .local(let fileName): return "本地文件 · \(fileName)"
        case .bundled(let fileName): return "内置默认真实源 · \(fileName)"
        }
    }

    public var isRemote: Bool {
        if case .remote = self { return true }
        return false
    }

    public var remoteURL: URL? {
        if case .remote(let urlString) = self { return URL(string: urlString) }
        return nil
    }
}

public enum StoredConfigurationKind: String, Equatable, Sendable, Codable {
    /// A regular TVBox config that owns `sites` directly.
    case config
    /// A multi-repo ("多仓") directory node; its sites live in child configs.
    case repository
}

public struct StoredConfiguration: Identifiable, Equatable, Sendable, Codable {
    public let id: UUID
    public var name: String
    public var origin: ConfigOrigin
    public var enabled: Bool
    public var rawContent: String
    public var addedAt: Date
    public var updatedAt: Date
    public var lastRefreshError: String?
    /// Defaults to `.config` for legacy state files.
    public var kind: StoredConfigurationKind?
    /// Parent repository configuration ID when this config was loaded from a
    /// multi-repo directory (nil for top-level configs).
    public var parentID: UUID?
    /// Normalized resolved URL of a child repository reference.
    public var sourceURL: String?

    public init(
        id: UUID = UUID(),
        name: String,
        origin: ConfigOrigin,
        enabled: Bool = true,
        rawContent: String,
        addedAt: Date = Date(),
        updatedAt: Date = Date(),
        lastRefreshError: String? = nil,
        kind: StoredConfigurationKind? = nil,
        parentID: UUID? = nil,
        sourceURL: String? = nil
    ) {
        self.id = id
        self.name = name
        self.origin = origin
        self.enabled = enabled
        self.rawContent = rawContent
        self.addedAt = addedAt
        self.updatedAt = updatedAt
        self.lastRefreshError = lastRefreshError
        self.kind = kind
        self.parentID = parentID
        self.sourceURL = sourceURL
    }

    public var isRepository: Bool {
        kind == .repository
    }

    public func parsedConfig() throws -> TVBoxConfig {
        try TVBoxConfigParser.parse(jsonString: rawContent)
    }
}

public struct SiteSelection: Equatable, Sendable, Codable {
    public var configurationID: UUID
    public var siteKey: String
    public var siteAPI: String
    public var categoryID: String?

    public init(configurationID: UUID, siteKey: String, siteAPI: String, categoryID: String? = nil) {
        self.configurationID = configurationID
        self.siteKey = siteKey
        self.siteAPI = siteAPI
        self.categoryID = categoryID
    }
}

public struct PersistedState: Equatable, Sendable, Codable {
    public var configurations: [StoredConfiguration]
    public var selection: SiteSelection?
    public var categoryBySite: [String: String]
    /// True once first-launch default real sources have been seeded (or the
    /// user deliberately removed them); prevents re-seeding after deletion.
    public var didSeedDefaultSources: Bool?

    public init(
        configurations: [StoredConfiguration] = [],
        selection: SiteSelection? = nil,
        categoryBySite: [String: String] = [:],
        didSeedDefaultSources: Bool? = nil
    ) {
        self.configurations = configurations
        self.selection = selection
        self.categoryBySite = categoryBySite
        self.didSeedDefaultSources = didSeedDefaultSources
    }
}

public enum ConfigurationStoreError: Error, LocalizedError, Equatable, Sendable {
    case corruptState(String)
    case ioFailure(String)

    public var errorDescription: String? {
        switch self {
        case .corruptState(let detail):
            return "本地状态文件损坏，无法读取：\(detail)"
        case .ioFailure(let detail):
            return "读写本地状态失败：\(detail)"
        }
    }
}

/// Persists configuration metadata, raw config JSON, enabled flags and the
/// current site/category selection in a single JSON state file. The default
/// location is `~/Library/Application Support/MacBox`, overridable through
/// `MACBOX_STATE_DIR` or an explicit directory for tests.
public final class ConfigurationStore: @unchecked Sendable {
    public let directoryURL: URL
    public var stateFileURL: URL { directoryURL.appendingPathComponent("state.json") }

    public init(directoryURL: URL? = nil) {
        if let directoryURL {
            self.directoryURL = directoryURL
        } else {
            self.directoryURL = Self.defaultDirectory()
        }
    }

    public static func defaultDirectory() -> URL {
        if let override = ProcessInfo.processInfo.environment["MACBOX_STATE_DIR"], !override.isEmpty {
            return URL(fileURLWithPath: override, isDirectory: true)
        }
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support", isDirectory: true)
        return base.appendingPathComponent("MacBox", isDirectory: true)
    }

    public func load() throws -> PersistedState {
        let fileManager = FileManager.default
        guard fileManager.fileExists(atPath: stateFileURL.path) else {
            return PersistedState()
        }
        let data: Data
        do {
            data = try Data(contentsOf: stateFileURL)
        } catch {
            throw ConfigurationStoreError.ioFailure(error.localizedDescription)
        }
        guard !data.isEmpty else {
            throw ConfigurationStoreError.corruptState("文件为空")
        }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        do {
            return try decoder.decode(PersistedState.self, from: data)
        } catch {
            throw ConfigurationStoreError.corruptState(error.localizedDescription)
        }
    }

    public func save(_ state: PersistedState) throws {
        let fileManager = FileManager.default
        do {
            try fileManager.createDirectory(at: directoryURL, withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            encoder.dateEncodingStrategy = .iso8601
            let data = try encoder.encode(state)
            try data.write(to: stateFileURL, options: .atomic)
        } catch {
            throw ConfigurationStoreError.ioFailure(error.localizedDescription)
        }
    }
}
