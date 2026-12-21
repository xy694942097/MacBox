import Foundation

enum NoticeTone: Equatable {
    case success
    case warning
    case info
}

struct SidebarSiteGroup: Identifiable {
    let id: UUID
    let configuration: StoredConfiguration
    let entries: [SiteEntry]
    /// Repository ID that hides this group (`nil` when not hidden). May be an
    /// ancestor root repository rather than the leaf config itself.
    let hiddenRepoID: UUID?
    let isHiddenRepo: Bool
    let isCollapsed: Bool
    let totalSupported: Int
    let totalUnsupported: Int
    let isMultiRepoChild: Bool
    let rootName: String?
}

struct SidebarFilterCounts: Equatable {
    var available: Int = 0
    var all: Int = 0
    var unsupported: Int = 0
    var hidden: Int = 0
}

struct RepositoryLoadSummary {
    var totalSites: Int = 0
    var supportedSites: Int = 0
    var unsupportedSites: Int = 0
    var repoCount: Int = 0
    var failedRepoCount: Int = 0
}

struct InstalledConfigSummary {
    var name: String
    var totalSites: Int
    var supportedSites: Int
    var unsupportedSites: Int
    var repoCount: Int
    var failedRepoCount: Int
    var isMultiRepo: Bool
}

struct ConfigTotals {
    var totalSites = 0
    var supportedSites = 0
    var unsupportedSites = 0
    var repoCount = 0
    var failedRepoCount = 0
    var isMultiRepo = false

    mutating func add(_ summary: InstalledConfigSummary) {
        totalSites += summary.totalSites
        supportedSites += summary.supportedSites
        unsupportedSites += summary.unsupportedSites
        repoCount += summary.repoCount
        failedRepoCount += summary.failedRepoCount
        isMultiRepo = isMultiRepo || summary.isMultiRepo
    }

    func asSummary(name: String) -> InstalledConfigSummary {
        InstalledConfigSummary(
            name: name,
            totalSites: totalSites,
            supportedSites: supportedSites,
            unsupportedSites: unsupportedSites,
            repoCount: repoCount,
            failedRepoCount: failedRepoCount,
            isMultiRepo: isMultiRepo
        )
    }
}

extension AppModel {
    // MARK: - Notices

    func setNotice(_ message: String?, tone: NoticeTone = .success) {
        noticeMessage = message
        noticeTone = tone
    }

    static func noticeText(prefix: String, summary: InstalledConfigSummary) -> String {
        var parts: [String] = [
            "共 \(summary.totalSites) 个站点，\(summary.supportedSites) 个协议兼容，\(summary.unsupportedSites) 个不支持"
        ]
        if summary.isMultiRepo {
            parts.append("\(summary.repoCount) 个子仓")
            if summary.failedRepoCount > 0 {
                parts.append("\(summary.failedRepoCount) 个仓库加载失败")
            }
        }
        return "\(prefix)：\(parts.joined(separator: "，"))"
    }

    static func noticeText(prefix: String, loadSummary summary: RepositoryLoadSummary) -> String {
        let installed = InstalledConfigSummary(
            name: prefix,
            totalSites: summary.totalSites,
            supportedSites: summary.supportedSites,
            unsupportedSites: summary.unsupportedSites,
            repoCount: summary.repoCount,
            failedRepoCount: summary.failedRepoCount,
            isMultiRepo: true
        )
        return noticeText(prefix: prefix, summary: installed)
    }

    // MARK: - Preferences

    func updateLibraryPreferences(_ mutate: (inout SourceLibraryPreferences) -> Void) {
        var updated = libraryPreferences
        mutate(&updated)
        libraryPreferences = updated
        ThemeRuntime.accentTheme = updated.accentTheme
        do {
            try libraryStore.save(updated)
            storageErrorMessage = nil
        } catch {
            storageErrorMessage = error.localizedDescription
        }
    }

    func setAppearanceMode(_ mode: AppAppearanceMode) {
        guard libraryPreferences.appearanceMode != mode else { return }
        updateLibraryPreferences { $0.appearanceMode = mode }
    }

    func setAccentTheme(_ theme: AppAccentTheme) {
        guard libraryPreferences.accentTheme != theme else { return }
        updateLibraryPreferences { $0.accentTheme = theme }
    }

    func toggleSidebarCollapsed() {
        updateLibraryPreferences { $0.sidebarCollapsed.toggle() }
    }

    func setSortMode(_ mode: SiteSortMode) {
        guard libraryPreferences.sortMode != mode else { return }
        updateLibraryPreferences { $0.sortMode = mode }
    }

    func toggleRepoCollapsed(_ configID: UUID) {
        updateLibraryPreferences {
            if $0.collapsedRepoIDs.contains(configID) {
                $0.collapsedRepoIDs.remove(configID)
            } else {
                $0.collapsedRepoIDs.insert(configID)
            }
        }
    }

    func setSiteFilter(_ mode: SiteFilterMode) {
        siteFilterMode = mode
    }

    func setSiteSearchQuery(_ query: String) {
        if siteSearchQuery != query { siteSearchQuery = query }
    }

    // MARK: - Configuration hierarchy helpers

    var configParentMap: [UUID: UUID?] {
        Dictionary(state.configurations.map { ($0.id, $0.parentID) }, uniquingKeysWith: { first, _ in first })
    }

    func config(withID id: UUID) -> StoredConfiguration? {
        state.configurations.first(where: { $0.id == id })
    }

    func isEffectivelyEnabled(_ config: StoredConfiguration) -> Bool {
        guard config.enabled else { return false }
        var visited: Set<UUID> = []
        var parent = config.parentID
        while let parentID = parent, !visited.contains(parentID) {
            visited.insert(parentID)
            guard let parentConfig = self.config(withID: parentID) else { break }
            if !parentConfig.enabled { return false }
            parent = parentConfig.parentID
        }
        return true
    }

    func directChildren(of parentID: UUID) -> [StoredConfiguration] {
        state.configurations.filter { $0.parentID == parentID }
    }

    func descendantConfigurations(of rootID: UUID) -> [StoredConfiguration] {
        var result: [StoredConfiguration] = []
        var visited: Set<UUID> = []
        var queue = directChildren(of: rootID)
        while !queue.isEmpty {
            let next = queue.removeFirst()
            guard !visited.contains(next.id) else { continue }
            visited.insert(next.id)
            result.append(next)
            queue.append(contentsOf: directChildren(of: next.id).filter { !visited.contains($0.id) })
        }
        return result
    }

    func subtreeConfigurations(of rootID: UUID) -> [StoredConfiguration] {
        guard let root = config(withID: rootID) else { return [] }
        let descendants = descendantConfigurations(of: rootID)
        let order = state.configurations.map(\.id)
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let sorted = descendants.sorted { (rank[$0.id] ?? Int.max) < (rank[$1.id] ?? Int.max) }
        return [root] + sorted
    }

    func relativeDepth(of config: StoredConfiguration, rootID: UUID) -> Int {
        var depth = 0
        var current = config
        var visited: Set<UUID> = []
        while let parentID = current.parentID, parentID != rootID || current.id != rootID {
            if visited.contains(current.id) { break }
            visited.insert(current.id)
            guard parentID != rootID else {
                depth += 0
                break
            }
            guard let parent = self.config(withID: parentID) else { break }
            depth += 1
            current = parent
        }
        if config.parentID == rootID { return 1 }
        return max(depth, 1)
    }

    func rootConfigurationName(for config: StoredConfiguration) -> String? {
        var visited: Set<UUID> = []
        var current = config
        while let parentID = current.parentID, !visited.contains(current.id) {
            visited.insert(current.id)
            guard let parent = self.config(withID: parentID) else { return nil }
            current = parent
        }
        return current.id == config.id ? nil : current.name
    }

    /// Direct + nested child repo rows shown under a multi-repo root card in
    /// Config Manager, including failed repository nodes.
    func repositoryChildRows(for rootID: UUID) -> [(config: StoredConfiguration, depth: Int)] {
        guard let root = config(withID: rootID), root.isRepository else { return [] }
        let rootOrder = subtreeConfigurations(of: rootID).map(\.id)
        let rank = Dictionary(rootOrder.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        func depth(of config: StoredConfiguration) -> Int {
            var depth = 0
            var current = config
            var visited: Set<UUID> = []
            while let parentID = current.parentID, parentID != rootID, !visited.contains(current.id) {
                visited.insert(current.id)
                guard let parent = self.config(withID: parentID) else { break }
                depth += 1
                current = parent
            }
            return depth
        }
        return subtreeConfigurations(of: rootID)
            .dropFirst()
            .map { ($0, depth(of: $0)) }
            .sorted { lhs, rhs in
                // Keep tree pre-order from the flattened state ordering.
                (rank[lhs.0.id] ?? Int.max) < (rank[rhs.0.id] ?? Int.max)
            }
    }

    func aggregateStats(for rootID: UUID) -> RepositoryLoadSummary {
        let subtree = subtreeConfigurations(of: rootID)
        var summary = RepositoryLoadSummary()
        for config in subtree {
            if config.id != rootID, config.lastRefreshError != nil {
                summary.failedRepoCount += 1
            }
            if config.isRepository { continue }
            summary.repoCount += 1
            if let parsed = parsedConfigs[config.id] {
                summary.totalSites += parsed.sites.count
                summary.supportedSites += parsed.supportedSites.count
                summary.unsupportedSites += parsed.unsupportedSites.count
            }
        }
        return summary
    }

    // MARK: - Sidebar query data

    func descriptor(for entry: SiteEntry) -> SiteDescriptor {
        SiteDescriptor(
            id: entry.id,
            configurationID: entry.configurationID,
            configurationName: entry.configurationName,
            name: entry.site.name,
            key: entry.site.key,
            api: entry.site.api,
            isSupported: entry.site.compatibility.isSupported
        )
    }

    var descriptorParentMap: [UUID: UUID?] {
        configParentMap
    }

    func orderedSiteEntries() -> [SiteEntry] {
        var entriesByConfig: [UUID: [SiteEntry]] = [:]
        var order: [UUID] = []
        for entry in availableSites {
            if entriesByConfig[entry.configurationID] == nil { order.append(entry.configurationID) }
            entriesByConfig[entry.configurationID, default: []].append(entry)
        }
        var result: [SiteEntry] = []
        for configID in order {
            let entries = entriesByConfig[configID] ?? []
            let descriptors = entries.map(descriptor(for:))
            let ordered = SourceLibraryQuery.ordered(
                descriptors,
                configurationID: configID,
                preferences: libraryPreferences
            )
            let byID = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            result.append(contentsOf: ordered.compactMap { byID[$0.id] })
        }
        return result
    }

    func selectionCandidates() -> [SelectionCandidate] {
        let parentMap = configParentMap
        return orderedSiteEntries().map { entry in
            let desc = descriptor(for: entry)
            return SelectionCandidate(
                id: entry.id,
                isSupported: desc.isSupported,
                isHidden: SourceLibraryQuery.isSiteHidden(desc, preferences: libraryPreferences, parentMap: parentMap)
            )
        }
    }

    var totalSupportedSiteCount: Int {
        availableSites.filter { $0.site.compatibility.isSupported }.count
    }

    func sidebarFilterCounts() -> SidebarFilterCounts {
        var counts = SidebarFilterCounts()
        let parentMap = configParentMap
        for config in state.configurations where !config.isRepository && isEffectivelyEnabled(config) {
            let hiddenRepo = SourceLibraryQuery.hidingRepoID(
                for: config.id,
                preferences: libraryPreferences,
                parentMap: parentMap
            ) != nil
            guard let parsed = parsedConfigs[config.id] else { continue }
            for site in parsed.sites {
                let entry = SiteEntry(configurationID: config.id, configurationName: config.name, site: site)
                if hiddenRepo || libraryPreferences.hiddenSiteIDs.contains(entry.id) {
                    counts.hidden += 1
                } else {
                    counts.all += 1
                    if site.compatibility.isSupported {
                        counts.available += 1
                    } else {
                        counts.unsupported += 1
                    }
                }
            }
        }
        return counts
    }

    /// Default filter is `.available`; when the loaded sources contain zero
    /// compatible sites at all, fall back to showing all unsupported sites so
    /// the user can inspect why nothing is playable (the filter hint says so).
    func effectiveSiteFilter() -> SiteFilterMode {
        if siteFilterMode == .available,
           totalSupportedSiteCount == 0,
           sidebarFilterCounts().unsupported > 0 {
            return .all
        }
        return siteFilterMode
    }

    func sidebarGroups(filter: SiteFilterMode, query: String) -> [SidebarSiteGroup] {
        var groups: [SidebarSiteGroup] = []
        let parentMap = configParentMap
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)

        var entriesByConfig: [UUID: [SiteEntry]] = [:]
        for entry in availableSites {
            entriesByConfig[entry.configurationID, default: []].append(entry)
        }

        for config in state.configurations where !config.isRepository && isEffectivelyEnabled(config) {
            let rawEntries = entriesByConfig[config.id] ?? []
            let descriptors = rawEntries.map(descriptor(for:))
            let entryByID = Dictionary(rawEntries.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            let totalSupported = descriptors.filter(\.isSupported).count
            let totalUnsupported = descriptors.count - totalSupported
            let hiddenRepoID = SourceLibraryQuery.hidingRepoID(
                for: config.id,
                preferences: libraryPreferences,
                parentMap: parentMap
            )
            let isMultiRepoChild = config.parentID != nil
            let rootName = rootConfigurationName(for: config)

            if filter == .hidden {
                if let hiddenRepoID {
                    let queryMatches: Bool
                    if trimmedQuery.isEmpty {
                        queryMatches = true
                    } else {
                        queryMatches = config.name.localizedCaseInsensitiveContains(trimmedQuery)
                            || descriptors.contains(where: { SourceLibraryQuery.matches($0, query: trimmedQuery) })
                    }
                    if queryMatches {
                        groups.append(SidebarSiteGroup(
                            id: config.id,
                            configuration: config,
                            entries: [],
                            hiddenRepoID: hiddenRepoID,
                            isHiddenRepo: true,
                            isCollapsed: false,
                            totalSupported: totalSupported,
                            totalUnsupported: totalUnsupported,
                            isMultiRepoChild: isMultiRepoChild,
                            rootName: rootName
                        ))
                    }
                } else {
                    let filtered = SourceLibraryQuery.filtered(
                        descriptors,
                        configurationID: config.id,
                        preferences: libraryPreferences,
                        parentMap: parentMap,
                        filter: .hidden,
                        query: trimmedQuery
                    )
                    let entries = filtered.compactMap { entryByID[$0.id] }
                    if !entries.isEmpty {
                        groups.append(SidebarSiteGroup(
                            id: config.id,
                            configuration: config,
                            entries: entries,
                            hiddenRepoID: nil,
                            isHiddenRepo: false,
                            isCollapsed: false,
                            totalSupported: totalSupported,
                            totalUnsupported: totalUnsupported,
                            isMultiRepoChild: isMultiRepoChild,
                            rootName: rootName
                        ))
                    }
                }
                continue
            }

            if hiddenRepoID != nil { continue }
            let filtered = SourceLibraryQuery.filtered(
                descriptors,
                configurationID: config.id,
                preferences: libraryPreferences,
                parentMap: parentMap,
                filter: filter,
                query: trimmedQuery
            )
            let entries = filtered.compactMap { entryByID[$0.id] }
            let hasError = config.lastRefreshError != nil
            if entries.isEmpty {
                if hasError && trimmedQuery.isEmpty {
                    groups.append(SidebarSiteGroup(
                        id: config.id,
                        configuration: config,
                        entries: [],
                        hiddenRepoID: nil,
                        isHiddenRepo: false,
                        isCollapsed: false,
                        totalSupported: totalSupported,
                        totalUnsupported: totalUnsupported,
                        isMultiRepoChild: isMultiRepoChild,
                        rootName: rootName
                    ))
                }
                continue
            }
            groups.append(SidebarSiteGroup(
                id: config.id,
                configuration: config,
                entries: entries,
                hiddenRepoID: nil,
                isHiddenRepo: false,
                isCollapsed: libraryPreferences.collapsedRepoIDs.contains(config.id),
                totalSupported: totalSupported,
                totalUnsupported: totalUnsupported,
                isMultiRepoChild: isMultiRepoChild,
                rootName: rootName
            ))
        }
        return groups
    }

    // MARK: - Sidebar actions

    func selectSiteEntry(id: String) {
        if let entry = availableSites.first(where: { $0.id == id }) {
            selectSite(entry)
        }
    }

    func hideSite(_ entry: SiteEntry) {
        guard !libraryPreferences.hiddenSiteIDs.contains(entry.id) else { return }
        let wasSelected = selectedSiteEntryID == entry.id
        updateLibraryPreferences { $0.hiddenSiteIDs.insert(entry.id) }
        if wasSelected {
            advanceSelectionAfterHiding(currentID: entry.id)
        }
    }

    func restoreSite(_ entry: SiteEntry) {
        updateLibraryPreferences { $0.hiddenSiteIDs.remove(entry.id) }
    }

    func hideRepo(_ configID: UUID) {
        guard config(withID: configID) != nil else { return }
        let affectedIDs = Set([configID] + descendantConfigurations(of: configID).map(\.id))
        let wasSelected = selectedEntry.map { affectedIDs.contains($0.configurationID) } ?? false
        let currentID = selectedSiteEntryID
        updateLibraryPreferences { $0.hiddenRepoIDs.insert(configID) }
        if wasSelected, let currentID {
            advanceSelectionAfterHiding(currentID: currentID)
        }
    }

    func restoreRepo(_ repoID: UUID) {
        updateLibraryPreferences { $0.hiddenRepoIDs.remove(repoID) }
    }

    func advanceSelectionAfterHiding(currentID: String) {
        let candidates = selectionCandidates()
        if let nextID = SiteSelectionResolver.nextCompatible(after: currentID, candidates: candidates),
           let entry = availableSites.first(where: { $0.id == nextID }) {
            selectSite(entry, persistSelection: true, activate: section == .browse)
        } else {
            clearSelection(persist: true)
        }
    }

    func moveSite(_ entry: SiteEntry, direction: SiteMoveDirection, visibleEntries: [SiteEntry]) {
        guard libraryPreferences.sortMode == .manual else { return }
        let allForRepo = availableSites.filter { $0.configurationID == entry.configurationID }
        let descriptors = allForRepo.map(descriptor(for:))
        let currentManualIDs = SourceLibraryQuery.manualIDs(
            for: descriptors,
            configurationID: entry.configurationID,
            preferences: libraryPreferences
        )
        guard let newOrder = SourceLibraryQuery.reorderedIDs(
            moving: entry.id,
            direction: direction,
            visibleIDs: visibleEntries.map(\.id),
            currentManualIDs: currentManualIDs
        ) else { return }
        // Reordering only changes persisted list order; selection and any
        // active playback context are deliberately untouched.
        updateLibraryPreferences { $0.siteOrderByRepo[entry.configurationID.uuidString] = newOrder }
    }

    // MARK: - Multi-repo loading / installation

    func makeRepoLoader(allowFileURLs: Bool) -> MultiRepoLoader {
        MultiRepoLoader(
            httpClient: httpClient,
            options: MultiRepoLoadOptions(maxDepth: 3, timeout: 20, allowFileURLs: allowFileURLs)
        )
    }

    func fetchConfigDocument(from url: URL) async throws -> (rawContent: String, document: ConfigDocument) {
        let loader = makeRepoLoader(allowFileURLs: false)
        return try await loader.fetchDocument(from: url)
    }

    @discardableResult
    func installRootDocument(
        rawContent: String,
        document: ConfigDocument,
        origin: ConfigOrigin,
        baseURL: URL?,
        allowFileURLs: Bool,
        fallbackName: String
    ) async -> InstalledConfigSummary {
        switch document {
        case .config(let config):
            let name = config.name?.trimmedNonEmpty ?? fallbackName
            let stored = StoredConfiguration(
                name: name,
                origin: origin,
                enabled: true,
                rawContent: rawContent
            )
            state.configurations.append(stored)
            rebuildConfigIndex()
            persistState()
            reconcileSelectionAfterConfigChange(activate: section == .browse)
            return InstalledConfigSummary(
                name: name,
                totalSites: config.sites.count,
                supportedSites: config.supportedSites.count,
                unsupportedSites: config.unsupportedSites.count,
                repoCount: 0,
                failedRepoCount: 0,
                isMultiRepo: false
            )
        case .directory(let directory):
            let name = directory.name?.trimmedNonEmpty ?? fallbackName
            let root = StoredConfiguration(
                name: name,
                origin: origin,
                enabled: true,
                rawContent: rawContent,
                kind: .repository,
                sourceURL: baseURL?.absoluteString
            )
            state.configurations.append(root)
            rebuildConfigIndex()
            persistState()
            let loadSummary = await applyRepositoryChildren(
                rootID: root.id,
                directory: directory,
                baseURL: baseURL,
                allowFileURLs: allowFileURLs
            )
            return InstalledConfigSummary(
                name: name,
                totalSites: loadSummary.totalSites,
                supportedSites: loadSummary.supportedSites,
                unsupportedSites: loadSummary.unsupportedSites,
                repoCount: loadSummary.repoCount,
                failedRepoCount: loadSummary.failedRepoCount,
                isMultiRepo: true
            )
        }
    }

    @discardableResult
    func applyRepositoryChildren(
        rootID: UUID,
        directory: RepoDirectory,
        baseURL: URL?,
        allowFileURLs: Bool
    ) async -> RepositoryLoadSummary {
        let loader = makeRepoLoader(allowFileURLs: allowFileURLs)
        let loadedNodes = await loader.loadChildren(of: directory, baseURL: baseURL)
        guard state.configurations.contains(where: { $0.id == rootID }) else {
            return RepositoryLoadSummary()
        }

        let oldDescendants = descendantConfigurations(of: rootID)
        let oldDescendantIDs = Set(oldDescendants.map(\.id))
        let oldByParentURL: [String: StoredConfiguration] = Dictionary(
            oldDescendants.map { config in
                ("\(config.parentID?.uuidString ?? "")|\(config.sourceURL ?? "")", config)
            },
            uniquingKeysWith: { first, _ in first }
        )
        let oldByURL: [String: StoredConfiguration] = Dictionary(
            oldDescendants.compactMap { config -> (String, StoredConfiguration)? in
                guard let source = config.sourceURL else { return nil }
                return (source, config)
            },
            uniquingKeysWith: { first, _ in first }
        )

        let now = Date()
        var usedExistingIDs: Set<UUID> = []

        func oldSubtree(of parentID: UUID) -> [StoredConfiguration] {
            var result: [StoredConfiguration] = []
            for child in oldDescendants where child.parentID == parentID {
                result.append(child)
                result.append(contentsOf: oldSubtree(of: child.id))
            }
            return result
        }

        func origin(for node: LoadedRepoNode) -> ConfigOrigin {
            if let urlString = node.urlString, let url = URL(string: urlString), url.isFileURL {
                let fileName = url.lastPathComponent.isEmpty ? node.name : url.lastPathComponent
                return .local(fileName: fileName)
            }
            if let urlString = node.urlString {
                return .remote(url: urlString)
            }
            return .local(fileName: node.name)
        }

        func flattenNodes(_ nodes: [LoadedRepoNode], parentID: UUID) -> [StoredConfiguration] {
            var result: [StoredConfiguration] = []
            for node in nodes {
                result.append(contentsOf: flattenNode(node, parentID: parentID))
            }
            return result
        }

        func flattenNode(_ node: LoadedRepoNode, parentID: UUID) -> [StoredConfiguration] {
            let sourceKey = node.urlString ?? ""
            let compositeKey = "\(parentID.uuidString)|\(sourceKey)"
            let existing = oldByParentURL[compositeKey]
                ?? (sourceKey.isEmpty ? nil : oldByURL[sourceKey])
            if let existing { usedExistingIDs.insert(existing.id) }
            let identifier = existing?.id
                ?? StableID.uuid(for: "repo-child|\(parentID.uuidString)|\(sourceKey)|\(node.name)")
            let existingConfig = existing

            var config = StoredConfiguration(
                id: identifier,
                name: node.name.isEmpty ? (existingConfig?.name ?? "未命名仓") : node.name,
                origin: origin(for: node),
                enabled: existingConfig?.enabled ?? true,
                rawContent: existingConfig?.rawContent ?? "",
                addedAt: existingConfig?.addedAt ?? now,
                updatedAt: now,
                lastRefreshError: nil,
                kind: .config,
                parentID: parentID,
                sourceURL: node.urlString ?? existingConfig?.sourceURL
            )

            switch node.content {
            case .failed(let message):
                if let existingConfig, !existingConfig.rawContent.isEmpty {
                    config = existingConfig
                    config.parentID = parentID
                    if let url = node.urlString { config.sourceURL = url }
                    config.lastRefreshError = message
                    config.updatedAt = now
                    return [config] + oldSubtree(of: existingConfig.id)
                }
                config.rawContent = ""
                config.kind = .config
                config.lastRefreshError = message
                return [config]
            case .config:
                config.kind = .config
                config.rawContent = node.rawContent ?? ""
                config.lastRefreshError = nil
                return [config]
            case .directory:
                config.kind = .repository
                config.rawContent = node.rawContent ?? ""
                config.lastRefreshError = nil
                let children = flattenNodes(node.children, parentID: config.id)
                return [config] + children
            }
        }

        let newDescendants = flattenNodes(loadedNodes, parentID: rootID)

        var updatedConfigs = state.configurations.filter { !oldDescendantIDs.contains($0.id) }
        if let rootIndex = updatedConfigs.firstIndex(where: { $0.id == rootID }) {
            updatedConfigs[rootIndex].updatedAt = now
            updatedConfigs[rootIndex].lastRefreshError = nil
            let insertionIndex = rootIndex + 1
            updatedConfigs.insert(contentsOf: newDescendants, at: insertionIndex)
        } else {
            updatedConfigs.append(contentsOf: newDescendants)
        }
        state.configurations = updatedConfigs

        let removedIDs = oldDescendantIDs.subtracting(Set(newDescendants.map(\.id)))
        if !removedIDs.isEmpty {
            state.categoryBySite = state.categoryBySite.filter { key, _ in
                !removedIDs.contains(where: { key.hasPrefix($0.uuidString + "|") })
            }
            if let selection = state.selection, removedIDs.contains(selection.configurationID) {
                state.selection = nil
            }
        }

        rebuildConfigIndex()
        persistState()
        reconcileSelectionAfterConfigChange(activate: section == .browse)

        var summary = RepositoryLoadSummary()
        for config in newDescendants {
            if config.lastRefreshError != nil {
                summary.failedRepoCount += 1
            }
            if config.isRepository { continue }
            summary.repoCount += 1
            if let parsed = parsedConfigs[config.id] {
                summary.totalSites += parsed.sites.count
                summary.supportedSites += parsed.supportedSites.count
                summary.unsupportedSites += parsed.unsupportedSites.count
            }
        }
        return summary
    }

    func refreshConfigWithRepositorySupport(id: UUID) async {
        guard !refreshingConfigIDs.contains(id),
              let initial = config(withID: id) else { return }
        refreshingConfigIDs.insert(id)
        defer { refreshingConfigIDs.remove(id) }

        do {
            let fetchURL = Self.refreshURL(for: initial)
            let rawContent: String
            let document: ConfigDocument
            if let fetchURL, fetchURL.isFileURL {
                let data = try Data(contentsOf: fetchURL)
                guard !data.isEmpty else { throw MultiRepoConfigError.missingContent }
                rawContent = try TVBoxConfigParser.decodeText(from: data)
                document = try MultiRepoConfigParser.parse(jsonString: rawContent, baseURL: fetchURL)
            } else if let fetchURL {
                let result = try await fetchConfigDocument(from: fetchURL)
                rawContent = result.rawContent
                document = result.document
            } else {
                let decoded = try TVBoxConfigParser.decodeText(from: Data(initial.rawContent.utf8))
                rawContent = decoded
                let base = initial.sourceURL.flatMap { URL(string: $0) }
                document = try MultiRepoConfigParser.parse(jsonString: decoded, baseURL: base)
            }

            guard let currentIndex = state.configurations.firstIndex(where: { $0.id == id }) else { return }
            switch document {
            case .config(let config):
                let oldDescendants = descendantConfigurations(of: id)
                let oldIDs = Set(oldDescendants.map(\.id))
                var updated = state.configurations[currentIndex]
                if let newName = config.name?.trimmedNonEmpty {
                    updated.name = newName
                }
                updated.kind = .config
                updated.rawContent = rawContent
                updated.updatedAt = Date()
                updated.lastRefreshError = nil
                state.configurations.removeAll { oldIDs.contains($0.id) }
                if let idx = state.configurations.firstIndex(where: { $0.id == id }) {
                    state.configurations[idx] = updated
                } else {
                    state.configurations.append(updated)
                }
                if !oldIDs.isEmpty {
                    state.categoryBySite = state.categoryBySite.filter { key, _ in
                        !oldIDs.contains(where: { key.hasPrefix($0.uuidString + "|") })
                    }
                    if let selection = state.selection, oldIDs.contains(selection.configurationID) {
                        state.selection = nil
                    }
                }
                rebuildConfigIndex()
                persistState()
                setNotice(
                    Self.noticeText(
                        prefix: "已刷新配置「\(updated.name)」",
                        summary: InstalledConfigSummary(
                            name: updated.name,
                            totalSites: config.sites.count,
                            supportedSites: config.supportedSites.count,
                            unsupportedSites: config.unsupportedSites.count,
                            repoCount: 0,
                            failedRepoCount: 0,
                            isMultiRepo: false
                        )
                    ),
                    tone: config.supportedSites.isEmpty ? .warning : .success
                )
                reconcileSelectionAfterConfigChange(activate: section == .browse)

            case .directory(let directory):
                var updated = state.configurations[currentIndex]
                if let newName = directory.name?.trimmedNonEmpty, initial.parentID == nil {
                    updated.name = newName
                }
                updated.kind = .repository
                updated.rawContent = rawContent
                updated.updatedAt = Date()
                updated.lastRefreshError = nil
                if let fetchURL { updated.sourceURL = fetchURL.absoluteString }
                state.configurations[currentIndex] = updated
                persistState()
                let summary = await applyRepositoryChildren(
                    rootID: id,
                    directory: directory,
                    baseURL: fetchURL,
                    allowFileURLs: fetchURL?.isFileURL ?? false
                )
                let isWarning = summary.supportedSites == 0 || summary.failedRepoCount > 0
                setNotice(
                    Self.noticeText(prefix: "已刷新多仓配置「\(updated.name)」", loadSummary: summary),
                    tone: isWarning ? .warning : .success
                )
            }
        } catch {
            guard let index = state.configurations.firstIndex(where: { $0.id == id }) else { return }
            state.configurations[index].lastRefreshError = Self.friendlyError(error, prefix: "刷新失败")
            persistState()
        }
    }

    private static func refreshURL(for config: StoredConfiguration) -> URL? {
        if let source = config.sourceURL, let url = URL(string: source), url.isFileURL {
            return url
        }
        if case .remote(let urlString) = config.origin {
            return URL(string: urlString)
        }
        if let source = config.sourceURL {
            return URL(string: source)
        }
        return nil
    }
}
