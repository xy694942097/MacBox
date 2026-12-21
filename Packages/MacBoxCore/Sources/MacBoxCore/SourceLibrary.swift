import Foundation

/// Sidebar/library presentation preferences persisted separately from the
/// configuration snapshot so that hiding, folding and manual ordering survive
/// restarts without changing the stored config schema.
public enum SiteFilterMode: String, CaseIterable, Codable, Sendable, Identifiable {
    case available
    case all
    case unsupported
    case hidden

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .available: return "可用"
        case .all: return "全部"
        case .unsupported: return "不支持"
        case .hidden: return "已隐藏"
        }
    }
}

public enum SiteSortMode: String, CaseIterable, Codable, Sendable, Identifiable {
    case manual
    case name
    case availability

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .manual: return "手动排序"
        case .name: return "按名称"
        case .availability: return "按可用状态"
        }
    }
}

public enum SiteMoveDirection: Sendable {
    case up
    case down
}

/// Window appearance preference. `system` follows the current macOS
/// appearance; `light` / `dark` pin the app to that palette.
public enum AppAppearanceMode: String, CaseIterable, Codable, Sendable, Identifiable {
    case system
    case light
    case dark

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .system: return "跟随系统"
        case .light: return "浅色"
        case .dark: return "深色"
        }
    }
}

/// A small curated set of accent colors used across controls, selection
/// states and focus rings. Each theme has a light and dark variant tuned for
/// readable contrast on its surfaces.
public enum AppAccentTheme: String, CaseIterable, Codable, Sendable, Identifiable {
    case blue
    case violet
    case teal
    case amber

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .blue: return "蓝色"
        case .violet: return "紫罗兰"
        case .teal: return "青绿"
        case .amber: return "琥珀"
        }
    }
}

public struct SourceLibraryPreferences: Equatable, Sendable, Codable {
    public var sidebarCollapsed: Bool
    public var hiddenSiteIDs: Set<String>
    public var hiddenRepoIDs: Set<UUID>
    public var collapsedRepoIDs: Set<UUID>
    public var sortMode: SiteSortMode
    /// Manual site order per repository (`configID.uuidString` -> ordered entry IDs).
    public var siteOrderByRepo: [String: [String]]
    public var appearanceMode: AppAppearanceMode
    public var accentTheme: AppAccentTheme

    public init(
        sidebarCollapsed: Bool = false,
        hiddenSiteIDs: Set<String> = [],
        hiddenRepoIDs: Set<UUID> = [],
        collapsedRepoIDs: Set<UUID> = [],
        sortMode: SiteSortMode = .manual,
        siteOrderByRepo: [String: [String]] = [:],
        appearanceMode: AppAppearanceMode = .system,
        accentTheme: AppAccentTheme = .blue
    ) {
        self.sidebarCollapsed = sidebarCollapsed
        self.hiddenSiteIDs = hiddenSiteIDs
        self.hiddenRepoIDs = hiddenRepoIDs
        self.collapsedRepoIDs = collapsedRepoIDs
        self.sortMode = sortMode
        self.siteOrderByRepo = siteOrderByRepo
        self.appearanceMode = appearanceMode
        self.accentTheme = accentTheme
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sidebarCollapsed = try container.decodeIfPresent(Bool.self, forKey: .sidebarCollapsed) ?? false
        hiddenSiteIDs = try container.decodeIfPresent(Set<String>.self, forKey: .hiddenSiteIDs) ?? []
        hiddenRepoIDs = try container.decodeIfPresent(Set<UUID>.self, forKey: .hiddenRepoIDs) ?? []
        collapsedRepoIDs = try container.decodeIfPresent(Set<UUID>.self, forKey: .collapsedRepoIDs) ?? []
        sortMode = try container.decodeIfPresent(SiteSortMode.self, forKey: .sortMode) ?? .manual
        siteOrderByRepo = try container.decodeIfPresent([String: [String]].self, forKey: .siteOrderByRepo) ?? [:]
        appearanceMode = try container.decodeIfPresent(AppAppearanceMode.self, forKey: .appearanceMode) ?? .system
        accentTheme = try container.decodeIfPresent(AppAccentTheme.self, forKey: .accentTheme) ?? .blue
    }
}

public enum SourceLibraryStoreError: Error, LocalizedError, Equatable, Sendable {
    case ioFailure(String)

    public var errorDescription: String? {
        switch self {
        case .ioFailure(let detail):
            return "读写站点库状态失败：\(detail)"
        }
    }
}

/// Persists sidebar fold/filter-independent preferences (hidden sites/repos,
/// collapsed groups, sort mode and manual order) to `library.json` alongside
/// the main state file. Missing or corrupt files gracefully fall back to
/// defaults so a damaged preference file can never block launch.
public final class SourceLibraryStore: @unchecked Sendable {
    public let fileURL: URL

    public init(directoryURL: URL) {
        self.fileURL = directoryURL.appendingPathComponent("library.json", isDirectory: false)
    }

    public init(fileURL: URL) {
        self.fileURL = fileURL
    }

    public func load() -> SourceLibraryPreferences {
        guard FileManager.default.fileExists(atPath: fileURL.path),
              let data = try? Data(contentsOf: fileURL),
              !data.isEmpty else {
            return SourceLibraryPreferences()
        }
        guard let decoded = try? JSONDecoder().decode(SourceLibraryPreferences.self, from: data) else {
            return SourceLibraryPreferences()
        }
        return decoded
    }

    public func save(_ preferences: SourceLibraryPreferences) throws {
        do {
            let directory = fileURL.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            let data = try encoder.encode(preferences)
            try data.write(to: fileURL, options: .atomic)
        } catch {
            throw SourceLibraryStoreError.ioFailure(error.localizedDescription)
        }
    }
}

/// A lightweight, value-type view of a sidebar site used by the pure
/// filtering/sorting/selection helpers below.
public struct SiteDescriptor: Equatable, Sendable, Identifiable {
    public let id: String
    public let configurationID: UUID
    public let configurationName: String
    public let name: String
    public let key: String
    public let api: String
    public let isSupported: Bool

    public init(
        id: String,
        configurationID: UUID,
        configurationName: String,
        name: String,
        key: String,
        api: String,
        isSupported: Bool
    ) {
        self.id = id
        self.configurationID = configurationID
        self.configurationName = configurationName
        self.name = name
        self.key = key
        self.api = api
        self.isSupported = isSupported
    }

    public var host: String {
        URLComponents(string: api)?.host?.lowercased() ?? ""
    }
}

public enum SourceLibraryQuery {
    public static func normalized(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Search matches site name, key (for configs that expose an opaque key),
    /// full API string and API host/domain.
    public static func matches(_ descriptor: SiteDescriptor, query: String) -> Bool {
        let q = normalized(query)
        guard !q.isEmpty else { return true }
        if descriptor.name.lowercased().contains(q) { return true }
        if !descriptor.key.isEmpty, descriptor.key.lowercased().contains(q) { return true }
        if descriptor.api.lowercased().contains(q) { return true }
        let host = descriptor.host
        if !host.isEmpty, host.contains(q) { return true }
        return false
    }

    /// Returns the hidden repository ID responsible for hiding `configID`
    /// (either itself or an ancestor repository), walking the parent chain.
    public static func hidingRepoID(
        for configID: UUID,
        preferences: SourceLibraryPreferences,
        parentMap: [UUID: UUID?]
    ) -> UUID? {
        var current: UUID? = configID
        var visited: Set<UUID> = []
        while let id = current, !visited.contains(id) {
            visited.insert(id)
            if preferences.hiddenRepoIDs.contains(id) { return id }
            if let parent = parentMap[id] ?? nil {
                current = parent
            } else {
                break
            }
        }
        return nil
    }

    public static func isRepoHidden(
        _ configID: UUID,
        preferences: SourceLibraryPreferences,
        parentMap: [UUID: UUID?]
    ) -> Bool {
        hidingRepoID(for: configID, preferences: preferences, parentMap: parentMap) != nil
    }

    public static func isSiteHidden(
        _ descriptor: SiteDescriptor,
        preferences: SourceLibraryPreferences,
        parentMap: [UUID: UUID?]
    ) -> Bool {
        if preferences.hiddenSiteIDs.contains(descriptor.id) { return true }
        return hidingRepoID(
            for: descriptor.configurationID,
            preferences: preferences,
            parentMap: parentMap
        ) != nil
    }

    private static func nameLess(_ lhs: String, _ rhs: String) -> Bool {
        let result = lhs.compare(
            rhs,
            options: [.caseInsensitive, .widthInsensitive],
            range: nil,
            locale: Locale(identifier: "zh_CN")
        )
        if result != .orderedSame { return result == .orderedAscending }
        return lhs < rhs
    }

    /// Applies the stored manual order for a repository, appending any newly
    /// discovered sites in declaration order.
    public static func manualOrdered(
        _ descriptors: [SiteDescriptor],
        configurationID: UUID,
        preferences: SourceLibraryPreferences
    ) -> [SiteDescriptor] {
        let stored = preferences.siteOrderByRepo[configurationID.uuidString] ?? []
        guard !stored.isEmpty else { return descriptors }
        let byID = Dictionary(descriptors.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var seen: Set<String> = []
        var result: [SiteDescriptor] = []
        result.reserveCapacity(descriptors.count)
        for id in stored {
            if let item = byID[id], !seen.contains(id) {
                seen.insert(id)
                result.append(item)
            }
        }
        for item in descriptors where !seen.contains(item.id) {
            seen.insert(item.id)
            result.append(item)
        }
        return result
    }

    public static func ordered(
        _ descriptors: [SiteDescriptor],
        configurationID: UUID,
        preferences: SourceLibraryPreferences
    ) -> [SiteDescriptor] {
        switch preferences.sortMode {
        case .manual:
            return manualOrdered(descriptors, configurationID: configurationID, preferences: preferences)
        case .name:
            return descriptors.sorted { lhs, rhs in
                if lhs.name != rhs.name { return nameLess(lhs.name, rhs.name) }
                return lhs.id < rhs.id
            }
        case .availability:
            return descriptors.sorted { lhs, rhs in
                if lhs.isSupported != rhs.isSupported { return lhs.isSupported }
                if lhs.name != rhs.name { return nameLess(lhs.name, rhs.name) }
                return lhs.id < rhs.id
            }
        }
    }

    /// Filters + orders one repository's sites according to the active filter
    /// mode, search query and user preferences.
    ///
    /// For `.hidden`, repository-level hiding is handled by the caller (the
    /// sidebar renders a compact restore row for the hidden repo); this method
    /// returns individually hidden sites for repositories that are not hidden,
    /// and an empty array for hidden repositories.
    public static func filtered(
        _ descriptors: [SiteDescriptor],
        configurationID: UUID,
        preferences: SourceLibraryPreferences,
        parentMap: [UUID: UUID?],
        filter: SiteFilterMode,
        query: String
    ) -> [SiteDescriptor] {
        let hiddenRepo = hidingRepoID(
            for: configurationID,
            preferences: preferences,
            parentMap: parentMap
        ) != nil
        let orderedSites = ordered(descriptors, configurationID: configurationID, preferences: preferences)
        switch filter {
        case .hidden:
            if hiddenRepo { return [] }
            return orderedSites.filter { preferences.hiddenSiteIDs.contains($0.id) && matches($0, query: query) }
        case .available:
            if hiddenRepo { return [] }
            return orderedSites.filter {
                $0.isSupported
                    && !preferences.hiddenSiteIDs.contains($0.id)
                    && matches($0, query: query)
            }
        case .unsupported:
            if hiddenRepo { return [] }
            return orderedSites.filter {
                !$0.isSupported
                    && !preferences.hiddenSiteIDs.contains($0.id)
                    && matches($0, query: query)
            }
        case .all:
            if hiddenRepo { return [] }
            return orderedSites.filter {
                !preferences.hiddenSiteIDs.contains($0.id) && matches($0, query: query)
            }
        }
    }

    /// Moves `id` one visible slot up/down relative to its visible neighbor,
    /// updating the full manual order without disturbing filtered-out sites.
    public static func reorderedIDs(
        moving id: String,
        direction: SiteMoveDirection,
        visibleIDs: [String],
        currentManualIDs: [String]
    ) -> [String]? {
        guard let index = visibleIDs.firstIndex(of: id) else { return nil }
        let neighborIndex = direction == .up ? index - 1 : index + 1
        guard visibleIDs.indices.contains(neighborIndex) else { return nil }
        let neighborID = visibleIDs[neighborIndex]
        var order = currentManualIDs
        order.removeAll { $0 == id }
        guard let neighborPosition = order.firstIndex(of: neighborID) else { return nil }
        let insertion = direction == .up ? neighborPosition : neighborPosition + 1
        order.insert(id, at: min(max(insertion, 0), order.count))
        return order
    }

    public static func manualIDs(
        for descriptors: [SiteDescriptor],
        configurationID: UUID,
        preferences: SourceLibraryPreferences
    ) -> [String] {
        manualOrdered(descriptors, configurationID: configurationID, preferences: preferences).map(\.id)
    }
}

public struct SelectionCandidate: Equatable, Sendable {
    public let id: String
    public let isSupported: Bool
    public let isHidden: Bool

    public init(id: String, isSupported: Bool, isHidden: Bool) {
        self.id = id
        self.isSupported = isSupported
        self.isHidden = isHidden
    }
}

/// Default/restored selection rules shared by launch and config changes.
/// An unsupported site is never auto-selected while a usable compatible site
/// exists; if there is no compatible site at all, prefer no selection so the
/// main area can show an honest warning instead of being taken over by an
/// unusable site (the user can still click one to inspect the reason).
public enum SiteSelectionResolver {
    public static func initial(savedID: String?, candidates: [SelectionCandidate]) -> String? {
        if let savedID,
           let saved = candidates.first(where: { $0.id == savedID }),
           saved.isSupported,
           !saved.isHidden {
            return savedID
        }
        return candidates.first(where: { $0.isSupported && !$0.isHidden })?.id
    }

    public static func reconcile(
        currentID: String?,
        savedID: String?,
        candidates: [SelectionCandidate]
    ) -> String? {
        let hasSelectableSupported = candidates.contains { $0.isSupported && !$0.isHidden }
        if let currentID,
           let current = candidates.first(where: { $0.id == currentID }),
           !current.isHidden,
           current.isSupported || !hasSelectableSupported {
            return currentID
        }
        if let savedID,
           let saved = candidates.first(where: { $0.id == savedID }),
           saved.isSupported,
           !saved.isHidden {
            return savedID
        }
        return candidates.first(where: { $0.isSupported && !$0.isHidden })?.id
    }

    /// After hiding the current site or its repository, choose the next
    /// available compatible site in display order (wrapping around).
    public static func nextCompatible(after id: String?, candidates: [SelectionCandidate]) -> String? {
        let usable = candidates.filter { $0.isSupported && !$0.isHidden }
        guard !usable.isEmpty else { return nil }
        if let id, let index = candidates.firstIndex(where: { $0.id == id }) {
            if index + 1 < candidates.count {
                for candidate in candidates[(index + 1)...] where candidate.isSupported && !candidate.isHidden {
                    return candidate.id
                }
            }
        }
        return usable.first?.id
    }
}
