import Foundation
import Combine

struct SiteEntry: Identifiable, Equatable {
    let configurationID: UUID
    let configurationName: String
    let site: TVBoxSite

    var id: String {
        "\(configurationID.uuidString)|\(site.key)|\(site.api)|\(site.name)"
    }

    func matches(_ selection: SiteSelection) -> Bool {
        configurationID == selection.configurationID
            && site.key == selection.siteKey
            && site.api == selection.siteAPI
    }
}

enum WorkspaceSection: Equatable {
    case browse
    case configs
}

enum BrowseRoute: Equatable {
    case list
    case detail
    case player
}

enum LoadPhase: Equatable {
    case idle
    case loading
    case loaded
    case failed(String)
}

enum ListPhase: Equatable {
    case idle
    case loading
    case loaded
    case empty
    case failed(String)
}

enum DetailPhase: Equatable {
    case idle
    case loading
    case loaded
    case failed(String)
}

struct PlaybackContext: Equatable {
    let detail: CMSVideoDetail
    let sourceIndex: Int
    let episodeIndex: Int
    let resolvedURL: URL?
    let resolvedFormat: MediaFormat?
    let qualityLabel: String?
    let usedQuarkSession: Bool
    let requiresCloudResolution: Bool

    init(
        detail: CMSVideoDetail,
        sourceIndex: Int,
        episodeIndex: Int,
        resolvedURL: URL? = nil,
        resolvedFormat: MediaFormat? = nil,
        qualityLabel: String? = nil,
        usedQuarkSession: Bool = false,
        requiresCloudResolution: Bool = false
    ) {
        self.detail = detail
        self.sourceIndex = sourceIndex
        self.episodeIndex = episodeIndex
        self.resolvedURL = resolvedURL
        self.resolvedFormat = resolvedFormat
        self.qualityLabel = qualityLabel
        self.usedQuarkSession = usedQuarkSession
        self.requiresCloudResolution = requiresCloudResolution
    }

    var source: CMSPlaySource { detail.playSources[sourceIndex] }
    var episode: CMSEpisode { source.episodes[episodeIndex] }

    var playbackURL: String {
        resolvedURL?.absoluteString ?? episode.rawURL
    }

    var isReadyToPlay: Bool {
        !requiresCloudResolution || resolvedURL != nil
    }

    func resolved(with playback: WoggResolvedPlayback) -> PlaybackContext {
        PlaybackContext(
            detail: detail,
            sourceIndex: sourceIndex,
            episodeIndex: episodeIndex,
            resolvedURL: playback.url,
            resolvedFormat: playback.format,
            qualityLabel: playback.qualityLabel,
            usedQuarkSession: playback.usedQuarkSession,
            requiresCloudResolution: true
        )
    }

    var id: String {
        "\(detail.summary.id)|\(sourceIndex)|\(episodeIndex)|\(episode.rawURL)|\(resolvedURL?.absoluteString ?? "unresolved")|\(usedQuarkSession)"
    }
}

@MainActor
final class AppModel: ObservableObject {
    let store: ConfigurationStore
    let libraryStore: SourceLibraryStore
    let httpClient: URLSessionHTTPClient
    let remoteConfigService: RemoteConfigService
    let cmsClient: CMSClient
    let woggClient: WoggClient
    let quarkAuthService: QuarkAuthService

    // MARK: Persisted state + derived config index

    @Published var state = PersistedState()
    @Published var libraryPreferences = SourceLibraryPreferences()
    @Published var parsedConfigs: [UUID: TVBoxConfig] = [:]
    @Published var configParseErrors: [UUID: String] = [:]
    @Published var stateLoadWarning: String?
    @Published var storageErrorMessage: String?

    // MARK: Navigation

    @Published var section: WorkspaceSection = .browse
    @Published var route: BrowseRoute = .list
    @Published var selectedSiteEntryID: String?

    // MARK: Browse state

    @Published var categories: [CMSCategory] = []
    @Published var selectedCategoryID: String?
    @Published var categoriesState: LoadPhase = .idle
    @Published var videos: [CMSVideoSummary] = []
    @Published var listState: ListPhase = .idle
    @Published var page: Int = 1
    @Published var pageCount: Int = 1
    @Published var loadingMore = false
    @Published var loadMoreError: String?
    @Published var searchText: String = ""
    @Published var activeSearchQuery: String?
    @Published var searchValidationError: String?

    // MARK: Detail + playback state

    @Published var detailSummary: CMSVideoSummary?
    @Published var loadedDetail: CMSVideoDetail?
    @Published var detailState: DetailPhase = .idle
    @Published var selectedSourceIndex: Int = 0
    @Published var playback: PlaybackContext?
    @Published var isResolvingPlayback = false
    @Published var playbackResolveError: String?

    // MARK: Quark cloud-drive auth UI state

    @Published var quarkCredentials: QuarkCredentials?
    @Published var isQuarkLoginPresented = false
    @Published var quarkQRLogin: QuarkQRLogin?
    @Published var isQuarkLoggingIn = false
    @Published var quarkLoginError: String?

    // MARK: Config management UI state

    @Published var addConfigError: String?
    @Published var isAddingRemoteConfig = false
    @Published var isImportingLocalConfig = false
    @Published var refreshingConfigIDs: Set<UUID> = []
    @Published var isAddRemoteSheetPresented = false
    @Published var isLocalImporterPresented = false
    @Published var alertMessage: String?
    @Published var noticeMessage: String?
    @Published var noticeTone: NoticeTone = .success

    // MARK: Sidebar filter/search UI state (not persisted; no remote fetches)

    @Published var siteFilterMode: SiteFilterMode = .available
    @Published var siteSearchQuery: String = ""

    // MARK: Internal tasks / generations

    var browseGeneration = 0
    var detailGeneration = 0
    var siteLoadTask: Task<Void, Never>?
    var listTask: Task<Void, Never>?
    var detailTask: Task<Void, Never>?
    var searchDebounceTask: Task<Void, Never>?
    var quarkLoginTask: Task<Void, Never>?
    var playbackResolveTask: Task<Void, Never>?
    var playbackResolveGeneration = 0
    var pendingPreferredCategoryID: String?

    init(
        store: ConfigurationStore = ConfigurationStore(),
        httpClient: URLSessionHTTPClient = URLSessionHTTPClient(),
        woggClient: WoggClient = WoggClient(),
        quarkAuthService: QuarkAuthService = QuarkAuthService()
    ) {
        self.store = store
        self.libraryStore = SourceLibraryStore(directoryURL: store.directoryURL)
        self.httpClient = httpClient
        self.remoteConfigService = RemoteConfigService(httpClient: httpClient)
        self.cmsClient = CMSClient(httpClient: httpClient)
        self.woggClient = woggClient
        self.quarkAuthService = quarkAuthService
        loadPersistedState()
        quarkCredentials = quarkAuthService.loadStoredCredentials()
        restoreInitialSelection()
        bootstrapDefaultSourcesIfNeeded()
        if ProcessInfo.processInfo.environment["MACBOX_AUTO_OPEN_QUARK_LOGIN"] == "1" {
            DispatchQueue.main.async { [weak self] in
                self?.openQuarkLogin()
            }
        }
    }

    // MARK: - Default real-source auto loading

    /// Seeds a set of live-tested real sources on first launch so the app is
    /// usable immediately without opening an import dialog. Tests can pin a
    /// fixed real config through `MACBOX_AUTO_CONFIG_PATH` or
    /// `MACBOX_AUTO_CONFIG_URLS`; `MACBOX_DISABLE_AUTO_DEFAULTS=1` is reserved
    /// for the dedicated import-flow test.
    func bootstrapDefaultSourcesIfNeeded() {
        guard state.configurations.isEmpty, state.didSeedDefaultSources != true else { return }
        let env = ProcessInfo.processInfo.environment
        if env["MACBOX_DISABLE_AUTO_DEFAULTS"] == "1" { return }

        if let rawURLs = env["MACBOX_AUTO_CONFIG_URLS"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawURLs.isEmpty {
            let urls = rawURLs
                .split(whereSeparator: { $0 == "," || $0 == "\n" || $0 == " " })
                .map(String.init)
                .compactMap { URL(string: $0) }
                .filter { url in
                    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
                    return url.host?.isEmpty == false
                }
            if !urls.isEmpty {
                seedRemoteDefaults(from: urls)
                return
            }
        }

        if let rawPath = env["MACBOX_AUTO_CONFIG_PATH"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawPath.isEmpty {
            seedLocalDefault(at: URL(fileURLWithPath: rawPath))
            return
        }

        if let bundled = Bundle.main.url(forResource: "DefaultSources", withExtension: "json") {
            seedLocalDefault(at: bundled)
            return
        }

        state.didSeedDefaultSources = true
        persistState()
        setNotice("自动加载默认真实源失败：应用内未找到 DefaultSources.json", tone: .warning)
    }

    func seedLocalDefault(at url: URL) {
        do {
            let data = try Data(contentsOf: url)
            guard !data.isEmpty else { throw TVBoxConfigError.emptyContent }
            let cleaned = try TVBoxConfigParser.decodeText(from: data)
            let document = try MultiRepoConfigParser.parse(jsonString: cleaned, baseURL: url)
            let fileName = url.lastPathComponent.isEmpty ? "DefaultSources.json" : url.lastPathComponent
            let origin = ConfigOrigin.bundled(fileName: fileName)
            switch document {
            case .config(let config):
                let name = config.name?.trimmedNonEmpty ?? "默认真实源"
                let stored = StoredConfiguration(
                    name: name,
                    origin: origin,
                    enabled: true,
                    rawContent: cleaned
                )
                state.configurations.append(stored)
                state.didSeedDefaultSources = true
                rebuildConfigIndex()
                persistState()
                setNotice(
                    "已自动加载真实源「\(name)」：共 \(config.sites.count) 个站点，\(config.supportedSites.count) 个协议兼容",
                    tone: config.supportedSites.isEmpty ? .warning : .success
                )
                reconcileSelectionAfterConfigChange(activate: section == .browse)
            case .directory(let directory):
                let name = directory.name?.trimmedNonEmpty ?? "默认真实源"
                let root = StoredConfiguration(
                    name: name,
                    origin: origin,
                    enabled: true,
                    rawContent: cleaned,
                    kind: .repository,
                    sourceURL: url.absoluteString
                )
                state.configurations.append(root)
                state.didSeedDefaultSources = true
                rebuildConfigIndex()
                persistState()
                setNotice("已自动加载多仓配置「\(name)」：正在加载子仓…", tone: .info)
                reconcileSelectionAfterConfigChange(activate: section == .browse)
                let rootID = root.id
                Task { [weak self] in
                    guard let self else { return }
                    let summary = await self.applyRepositoryChildren(
                        rootID: rootID,
                        directory: directory,
                        baseURL: url,
                        allowFileURLs: true
                    )
                    self.setNotice(
                        Self.noticeText(prefix: "已自动加载多仓配置「\(name)」", loadSummary: summary),
                        tone: summary.supportedSites == 0 ? .warning : .success
                    )
                }
            }
        } catch {
            state.didSeedDefaultSources = true
            persistState()
            setNotice(
                "自动加载默认真实源失败：\(Self.friendlyError(error, prefix: "配置解析失败"))",
                tone: .warning
            )
        }
    }

    func seedRemoteDefaults(from urls: [URL]) {
        Task { [weak self] in
            guard let self else { return }
            var summaries: [InstalledConfigSummary] = []
            var errors: [String] = []
            for url in urls {
                do {
                    let result = try await self.fetchConfigDocument(from: url)
                    let fallback = url.host ?? "远程真实源"
                    let summary = await self.installRootDocument(
                        rawContent: result.rawContent,
                        document: result.document,
                        origin: .remote(url: url.absoluteString),
                        baseURL: url,
                        allowFileURLs: false,
                        fallbackName: fallback
                    )
                    summaries.append(summary)
                } catch {
                    errors.append("\(url.host ?? url.absoluteString)：\(error.localizedDescription)")
                }
            }
            self.state.didSeedDefaultSources = true
            self.rebuildConfigIndex()
            self.persistState()
            if !summaries.isEmpty {
                let total = summaries.reduce(into: ConfigTotals()) { $0.add($1) }
                let prefix: String
                if summaries.count == 1 {
                    prefix = "已添加配置「\(summaries[0].name)」"
                } else {
                    prefix = "已自动加载 \(summaries.count) 个远程真实源配置"
                }
                let message = Self.noticeText(prefix: prefix, summary: total.asSummary(name: summaries.count == 1 ? summaries[0].name : "远程配置"))
                self.setNotice(message, tone: total.supportedSites == 0 ? .warning : .success)
                self.reconcileSelectionAfterConfigChange(activate: self.section == .browse)
            } else {
                self.setNotice(
                    "自动加载远程真实源失败：\(errors.joined(separator: "；"))",
                    tone: .warning
                )
            }
        }
    }

    // MARK: - Derived site list

    var availableSites: [SiteEntry] {
        var entries: [SiteEntry] = []
        var seenIDs = Set<String>()
        for config in state.configurations where isEffectivelyEnabled(config) {
            guard let parsed = parsedConfigs[config.id] else { continue }
            for site in parsed.sites {
                let entry = SiteEntry(
                    configurationID: config.id,
                    configurationName: config.name,
                    site: site
                )
                // Some public configs list the exact same site definition
                // twice; keep the first so SwiftUI identities and source-tree
                // lookups stay unique.
                guard seenIDs.insert(entry.id).inserted else { continue }
                entries.append(entry)
            }
        }
        return entries
    }

    var selectedEntry: SiteEntry? {
        guard let selectedSiteEntryID else { return nil }
        return availableSites.first(where: { $0.id == selectedSiteEntryID })
    }

    var enabledConfigCount: Int {
        state.configurations.filter(\.enabled).count
    }

    func configName(for entry: SiteEntry) -> String {
        entry.configurationName
    }

    // MARK: - Persistence

    func loadPersistedState() {
        do {
            state = try store.load()
        } catch {
            stateLoadWarning = error.localizedDescription
            state = PersistedState()
        }
        libraryPreferences = libraryStore.load()
        ThemeRuntime.accentTheme = libraryPreferences.accentTheme
        rebuildConfigIndex()
    }

    func rebuildConfigIndex() {
        var parsed: [UUID: TVBoxConfig] = [:]
        var errors: [UUID: String] = [:]
        for config in state.configurations {
            if config.isRepository {
                // Multi-repo directories hold child references, not sites.
                continue
            }
            if config.rawContent.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                // Failed child repository stub; its error lives in lastRefreshError.
                continue
            }
            do {
                parsed[config.id] = try config.parsedConfig()
            } catch {
                errors[config.id] = error.localizedDescription
            }
        }
        parsedConfigs = parsed
        configParseErrors = errors
    }

    func persistState() {
        do {
            try store.save(state)
            storageErrorMessage = nil
        } catch {
            storageErrorMessage = error.localizedDescription
        }
    }

    func categoryKey(for entry: SiteEntry) -> String {
        "\(entry.configurationID.uuidString)|\(entry.site.key)|\(entry.site.api)"
    }

    func selection(for entry: SiteEntry, categoryID: String?) -> SiteSelection {
        SiteSelection(
            configurationID: entry.configurationID,
            siteKey: entry.site.key,
            siteAPI: entry.site.api,
            categoryID: categoryID
        )
    }

    // MARK: - Selection restoration

    func restoreInitialSelection() {
        let sites = availableSites
        guard !sites.isEmpty else {
            selectedSiteEntryID = nil
            return
        }
        let candidates = selectionCandidates()
        let savedEntry = state.selection.flatMap { selection in
            sites.first(where: { $0.matches(selection) })
        }
        let preferredID = SiteSelectionResolver.initial(savedID: savedEntry?.id, candidates: candidates)
        if let preferredID, let entry = sites.first(where: { $0.id == preferredID }) {
            let isRestoringSaved = savedEntry?.id == entry.id
            let storedCategory = (isRestoringSaved ? state.selection?.categoryID : nil)
                ?? state.categoryBySite[categoryKey(for: entry)]
            selectSite(
                entry,
                persistSelection: !isRestoringSaved,
                preferredCategoryID: storedCategory,
                activate: false
            )
        } else {
            clearSelection(persist: true)
        }
    }

    func reconcileSelectionAfterConfigChange(activate: Bool) {
        let sites = availableSites
        guard !sites.isEmpty else {
            clearSelection(persist: true)
            return
        }
        let candidates = selectionCandidates()
        let savedEntry = state.selection.flatMap { selection in
            sites.first(where: { $0.matches(selection) })
        }
        let preferredID = SiteSelectionResolver.reconcile(
            currentID: selectedSiteEntryID,
            savedID: savedEntry?.id,
            candidates: candidates
        )
        if let preferredID, let entry = sites.first(where: { $0.id == preferredID }) {
            if selectedSiteEntryID == preferredID, selectedEntry != nil {
                if state.selection == nil {
                    state.selection = selection(for: entry, categoryID: selectedCategoryID)
                    persistState()
                }
                return
            }
            let storedCategory = (savedEntry?.id == entry.id ? state.selection?.categoryID : nil)
                ?? state.categoryBySite[categoryKey(for: entry)]
            selectSite(entry, persistSelection: true, preferredCategoryID: storedCategory, activate: activate)
            return
        }
        clearSelection(persist: true)
    }

    func clearSelection(persist: Bool) {
        browseGeneration += 1
        detailGeneration += 1
        siteLoadTask?.cancel()
        listTask?.cancel()
        detailTask?.cancel()
        cancelPlaybackResolution()
        playbackResolveError = nil
        selectedSiteEntryID = nil
        route = .list
        categories = []
        categoriesState = .idle
        selectedCategoryID = nil
        videos = []
        listState = .idle
        page = 1
        pageCount = 1
        loadingMore = false
        loadMoreError = nil
        searchText = ""
        activeSearchQuery = nil
        searchValidationError = nil
        detailSummary = nil
        loadedDetail = nil
        detailState = .idle
        playback = nil
        state.selection = nil
        if persist { persistState() }
    }

    // MARK: - Site / category / list navigation

    func selectSite(
        _ entry: SiteEntry,
        persistSelection: Bool = true,
        preferredCategoryID: String? = nil,
        activate: Bool = true
    ) {
        browseGeneration += 1
        detailGeneration += 1
        let generation = browseGeneration
        siteLoadTask?.cancel()
        listTask?.cancel()
        detailTask?.cancel()
        searchDebounceTask?.cancel()
        cancelPlaybackResolution()
        playbackResolveError = nil

        if activate { section = .browse }
        route = .list
        playback = nil
        detailSummary = nil
        loadedDetail = nil
        detailState = .idle
        selectedSiteEntryID = entry.id

        categories = []
        selectedCategoryID = nil
        categoriesState = .idle
        videos = []
        listState = .idle
        page = 1
        pageCount = 1
        loadingMore = false
        loadMoreError = nil
        searchText = ""
        activeSearchQuery = nil
        searchValidationError = nil
        pendingPreferredCategoryID = preferredCategoryID ?? state.categoryBySite[categoryKey(for: entry)]

        if persistSelection {
            state.selection = selection(for: entry, categoryID: nil)
            persistState()
        }

        guard case .appleCMSJSON(let baseURL) = entry.site.compatibility else {
            // Unsupported sites are never loaded over the network.
            categoriesState = .idle
            listState = .idle
            return
        }

        categoriesState = .loading
        siteLoadTask = Task { [weak self] in
            guard let self else { return }
            do {
                let fetched = try await self.cmsClient.fetchCategories(baseURL: baseURL)
                guard !Task.isCancelled, self.browseGeneration == generation, self.selectedSiteEntryID == entry.id else { return }
                self.categories = fetched
                self.categoriesState = .loaded
                let preferred = self.pendingPreferredCategoryID
                self.pendingPreferredCategoryID = nil
                if let preferred, fetched.contains(where: { $0.id == preferred }) {
                    self.selectedCategoryID = preferred
                } else {
                    self.selectedCategoryID = fetched.first?.id
                }
                if let categoryID = self.selectedCategoryID {
                    self.state.categoryBySite[self.categoryKey(for: entry)] = categoryID
                }
                if var saved = self.state.selection, entry.matches(saved) {
                    saved.categoryID = self.selectedCategoryID
                    self.state.selection = saved
                }
                self.persistState()
                self.loadList(page: 1, append: false)
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, self.browseGeneration == generation, self.selectedSiteEntryID == entry.id else { return }
                self.categoriesState = .failed(error.localizedDescription)
                self.listState = .idle
            }
        }
    }

    func retrySite() {
        if let entry = selectedEntry {
            let preferred = selectedCategoryID ?? pendingPreferredCategoryID
            selectSite(entry, persistSelection: true, preferredCategoryID: preferred, activate: false)
        }
    }

    func selectCategory(_ categoryID: String) {
        guard selectedEntry != nil else { return }
        if selectedCategoryID == categoryID, activeSearchQuery == nil, case .failed = listState {
            loadList(page: 1, append: false)
            return
        }
        guard selectedCategoryID != categoryID || activeSearchQuery != nil else { return }
        searchDebounceTask?.cancel()
        selectedCategoryID = categoryID
        searchText = ""
        searchValidationError = nil
        activeSearchQuery = nil
        if let entry = selectedEntry {
            state.categoryBySite[categoryKey(for: entry)] = categoryID
            if var saved = state.selection, entry.matches(saved) {
                saved.categoryID = categoryID
                state.selection = saved
            }
            persistState()
        }
        loadList(page: 1, append: false)
    }

    /// Called from the search field's `onChange`: waits for a short pause in
    /// typing before firing a network search so every keystroke never hits the
    /// remote CMS API. Submitting with Return still triggers immediately.
    func searchInputChanged(_ newValue: String) {
        searchDebounceTask?.cancel()
        let keyword = newValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !keyword.isEmpty else {
            searchValidationError = nil
            if activeSearchQuery != nil {
                activeSearchQuery = nil
                reloadAfterSearchCleared()
            }
            return
        }
        guard selectedEntry != nil else { return }
        searchValidationError = nil
        searchDebounceTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 550_000_000)
            guard !Task.isCancelled, let self else { return }
            let current = self.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            guard current == keyword else { return }
            self.activeSearchQuery = keyword
            self.loadList(page: 1, append: false)
        }
    }

    func submitSearch() {
        searchDebounceTask?.cancel()
        let keyword = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !keyword.isEmpty else {
            searchValidationError = "请输入搜索关键词"
            return
        }
        guard selectedEntry != nil else { return }
        searchValidationError = nil
        activeSearchQuery = keyword
        loadList(page: 1, append: false)
    }

    func clearSearch() {
        searchDebounceTask?.cancel()
        guard activeSearchQuery != nil || !searchText.isEmpty || searchValidationError != nil else { return }
        searchText = ""
        searchValidationError = nil
        activeSearchQuery = nil
        reloadAfterSearchCleared()
    }

    private func reloadAfterSearchCleared() {
        if let entry = selectedEntry, case .woggCloud = entry.site.compatibility {
            loadList(page: 1, append: false)
        } else if case .loaded = categoriesState {
            loadList(page: 1, append: false)
        } else {
            retrySite()
        }
    }

    func retryCurrentList() {
        if case .failed = categoriesState {
            retrySite()
            return
        }
        loadList(page: 1, append: false)
    }

    func loadMore() {
        guard case .loaded = listState, !loadingMore, page < pageCount else { return }
        loadList(page: page + 1, append: true)
    }

    var hasMorePages: Bool {
        if case .loaded = listState {
            return page < pageCount
        }
        return false
    }

    var selectedCategoryName: String {
        guard let selectedCategoryID else { return "全部内容" }
        return categories.first(where: { $0.id == selectedCategoryID })?.name ?? "分类 \(selectedCategoryID)"
    }

    func loadList(page: Int, append: Bool) {
        guard let entry = selectedEntry else { return }
        let compatibility = entry.site.compatibility
        let isWogg: Bool
        let baseURL: URL?
        switch compatibility {
        case .appleCMSJSON(let url):
            isWogg = false
            baseURL = url
        case .woggCloud:
            isWogg = true
            baseURL = nil
        default:
            return
        }
        let generation = browseGeneration
        listTask?.cancel()
        let keyword = activeSearchQuery
        let categoryID = selectedCategoryID

        if isWogg, keyword == nil {
            videos = []
            listState = .idle
            self.page = 1
            pageCount = 1
            loadingMore = false
            loadMoreError = nil
            return
        }

        if append {
            loadingMore = true
            loadMoreError = nil
        } else {
            videos = []
            listState = .loading
            self.page = page
            pageCount = page
            loadingMore = false
            loadMoreError = nil
        }

        let wogg = woggClient
        let cms = cmsClient

        listTask = Task { [weak self] in
            guard let self else { return }
            do {
                let result: CMSPage
                if isWogg {
                    guard let keyword else { return }
                    result = try await wogg.search(keyword: keyword)
                } else if let baseURL {
                    if let keyword {
                        result = try await cms.search(baseURL: baseURL, keyword: keyword, page: page)
                    } else {
                        result = try await cms.fetchVideos(baseURL: baseURL, categoryId: categoryID, page: page)
                    }
                } else {
                    return
                }
                guard !Task.isCancelled, self.browseGeneration == generation else { return }
                if append {
                    self.videos.append(contentsOf: result.items)
                    self.page = result.page
                    self.pageCount = result.pageCount
                    self.loadingMore = false
                    if self.videos.isEmpty {
                        self.listState = .empty
                    }
                } else {
                    self.videos = result.items
                    self.page = result.page
                    self.pageCount = result.pageCount
                    self.listState = result.items.isEmpty ? .empty : .loaded
                }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, self.browseGeneration == generation else { return }
                if append {
                    self.loadingMore = false
                    self.loadMoreError = error.localizedDescription
                } else {
                    self.videos = []
                    self.listState = .failed(error.localizedDescription)
                }
            }
        }
    }

    // MARK: - Detail / player navigation

    func openDetail(_ summary: CMSVideoSummary) {
        guard let entry = selectedEntry else { return }
        let isWogg: Bool
        let baseURL: URL?
        switch entry.site.compatibility {
        case .appleCMSJSON(let url):
            isWogg = false
            baseURL = url
        case .woggCloud:
            isWogg = true
            baseURL = nil
        default:
            return
        }
        section = .browse
        route = .detail
        detailSummary = summary
        loadedDetail = nil
        detailState = .loading
        selectedSourceIndex = 0
        playback = nil
        cancelPlaybackResolution()
        playbackResolveError = nil
        detailTask?.cancel()
        detailGeneration += 1
        let generation = detailGeneration
        let browseGen = browseGeneration
        let wogg = woggClient
        let cms = cmsClient

        detailTask = Task { [weak self] in
            guard let self else { return }
            do {
                let detail: CMSVideoDetail
                if isWogg {
                    detail = try await wogg.fetchDetail(videoID: summary.id)
                } else if let baseURL {
                    detail = try await cms.fetchDetail(baseURL: baseURL, videoID: summary.id)
                } else {
                    return
                }
                guard !Task.isCancelled, self.browseGeneration == browseGen, self.detailGeneration == generation else { return }
                self.loadedDetail = detail
                self.selectedSourceIndex = 0
                self.detailState = .loaded
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, self.browseGeneration == browseGen, self.detailGeneration == generation else { return }
                self.loadedDetail = nil
                self.detailState = .failed(error.localizedDescription)
            }
        }
    }

    func retryDetail() {
        guard let summary = detailSummary else { return }
        openDetail(summary)
    }

    func backToBrowseList() {
        detailTask?.cancel()
        detailGeneration += 1
        cancelPlaybackResolution()
        playbackResolveError = nil
        route = .list
        detailSummary = nil
        loadedDetail = nil
        detailState = .idle
        playback = nil
    }

    func selectSource(_ index: Int) {
        guard let detail = loadedDetail, detail.playSources.indices.contains(index) else { return }
        selectedSourceIndex = index
    }

    func openPlayer(sourceIndex: Int, episodeIndex: Int) {
        guard let detail = loadedDetail,
              detail.playSources.indices.contains(sourceIndex),
              detail.playSources[sourceIndex].episodes.indices.contains(episodeIndex) else { return }
        let episode = detail.playSources[sourceIndex].episodes[episodeIndex]
        let isCloud = WoggEpisodeURL.parse(episode.rawURL) != nil
        cancelPlaybackResolution()
        playbackResolveError = nil
        playback = PlaybackContext(
            detail: detail,
            sourceIndex: sourceIndex,
            episodeIndex: episodeIndex,
            requiresCloudResolution: isCloud
        )
        route = .player
        if isCloud {
            resolvePlaybackForCurrentContext(force: true)
        }
    }

    func switchPlayback(sourceIndex: Int, episodeIndex: Int) {
        guard let detail = loadedDetail,
              detail.playSources.indices.contains(sourceIndex),
              detail.playSources[sourceIndex].episodes.indices.contains(episodeIndex) else { return }
        let episode = detail.playSources[sourceIndex].episodes[episodeIndex]
        let isCloud = WoggEpisodeURL.parse(episode.rawURL) != nil
        cancelPlaybackResolution()
        playbackResolveError = nil
        playback = PlaybackContext(
            detail: detail,
            sourceIndex: sourceIndex,
            episodeIndex: episodeIndex,
            requiresCloudResolution: isCloud
        )
        if isCloud {
            resolvePlaybackForCurrentContext(force: true)
        }
    }

    func backToDetail() {
        cancelPlaybackResolution()
        playbackResolveError = nil
        playback = nil
        route = .detail
    }

    // MARK: - Cloud playback resolution + Quark auth

    var isQuarkLoggedIn: Bool {
        quarkCredentials != nil
    }

    func resolvePlaybackForCurrentContext(force: Bool = false) {
        guard let context = playback, context.requiresCloudResolution else {
            cancelPlaybackResolution()
            playbackResolveError = nil
            return
        }
        if !force, context.resolvedURL != nil { return }
        playbackResolveTask?.cancel()
        playbackResolveGeneration += 1
        let generation = playbackResolveGeneration
        let episode = context.episode
        let credentials = quarkCredentials
        let expectedSourceIndex = context.sourceIndex
        let expectedEpisodeIndex = context.episodeIndex
        let expectedRawURL = episode.rawURL
        let wogg = woggClient
        isResolvingPlayback = true
        playbackResolveError = nil

        playbackResolveTask = Task { [weak self] in
            do {
                let resolved = try await wogg.resolvePlaybackURL(for: episode, credentials: credentials)
                guard !Task.isCancelled, let self, self.playbackResolveGeneration == generation else { return }
                guard self.route == .player,
                      let current = self.playback,
                      current.sourceIndex == expectedSourceIndex,
                      current.episodeIndex == expectedEpisodeIndex,
                      current.episode.rawURL == expectedRawURL else { return }
                self.playback = current.resolved(with: resolved)
                self.isResolvingPlayback = false
                self.playbackResolveError = nil
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, let self, self.playbackResolveGeneration == generation else { return }
                guard self.route == .player,
                      let current = self.playback,
                      current.sourceIndex == expectedSourceIndex,
                      current.episodeIndex == expectedEpisodeIndex,
                      current.episode.rawURL == expectedRawURL else { return }
                self.isResolvingPlayback = false
                self.playbackResolveError = error.localizedDescription
            }
        }
    }

    func retryPlaybackResolution() {
        resolvePlaybackForCurrentContext(force: true)
    }

    private func cancelPlaybackResolution() {
        playbackResolveGeneration += 1
        playbackResolveTask?.cancel()
        playbackResolveTask = nil
        isResolvingPlayback = false
    }

    private func refreshPlaybackAfterAuthChange() {
        guard route == .player, let context = playback, context.requiresCloudResolution else { return }
        resolvePlaybackForCurrentContext(force: true)
    }

    func openQuarkLogin() {
        isQuarkLoginPresented = true
        quarkLoginError = nil
        if quarkCredentials == nil && quarkQRLogin == nil && !isQuarkLoggingIn {
            beginQuarkQRLogin()
        }
    }

    func beginQuarkQRLogin() {
        quarkLoginTask?.cancel()
        quarkLoginTask = nil
        quarkQRLogin = nil
        quarkLoginError = nil
        isQuarkLoggingIn = true
        let auth = quarkAuthService
        quarkLoginTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let qr = try await auth.createQRCode()
                    guard !Task.isCancelled, let self else { return }
                    self.quarkQRLogin = qr
                    self.quarkLoginError = nil
                    do {
                        let credentials = try await auth.authorize(qrToken: qr.token)
                        guard !Task.isCancelled else { return }
                        self.quarkCredentials = credentials
                        self.quarkQRLogin = nil
                        self.isQuarkLoggingIn = false
                        self.quarkLoginError = nil
                        self.isQuarkLoginPresented = false
                        self.setNotice("夸克网盘扫码登录成功，登录会话已保存到本机钥匙串", tone: .success)
                        self.refreshPlaybackAfterAuthChange()
                        return
                    } catch let error as QuarkError {
                        if case .expiredOrCancelled = error {
                            guard !Task.isCancelled else { return }
                            self.quarkQRLogin = nil
                            self.quarkLoginError = "二维码已过期，正在自动刷新…"
                            try? await Task.sleep(nanoseconds: 800_000_000)
                            continue
                        }
                        throw error
                    }
                } catch is CancellationError {
                    return
                } catch {
                    guard !Task.isCancelled, let self else { return }
                    self.isQuarkLoggingIn = false
                    self.quarkQRLogin = nil
                    self.quarkLoginError = error.localizedDescription
                    return
                }
            }
        }
    }

    func closeQuarkLogin() {
        quarkLoginTask?.cancel()
        quarkLoginTask = nil
        isQuarkLoginPresented = false
        quarkQRLogin = nil
        isQuarkLoggingIn = false
        quarkLoginError = nil
    }

    func logoutQuark() {
        quarkLoginTask?.cancel()
        quarkLoginTask = nil
        do {
            try quarkAuthService.clearStoredCredentials()
            quarkCredentials = nil
            quarkQRLogin = nil
            isQuarkLoggingIn = false
            quarkLoginError = nil
            setNotice("已退出夸克网盘登录并清除本机保存的会话", tone: .info)
            refreshPlaybackAfterAuthChange()
        } catch {
            quarkLoginError = "清除本机钥匙串失败：\(error.localizedDescription)"
        }
    }

    // MARK: - Misc UI helpers

    func showConfigManager() {
        section = .configs
    }

    func showBrowse() {
        section = .browse
    }

    func dismissNotice() {
        noticeMessage = nil
    }

    func dismissAlert() {
        alertMessage = nil
    }

    func dismissStateLoadWarning() {
        stateLoadWarning = nil
    }

    static func friendlyError(_ error: Error, prefix: String) -> String {
        let detail: String
        if let localized = error as? LocalizedError, let description = localized.errorDescription, !description.isEmpty {
            detail = description
        } else {
            detail = error.localizedDescription
        }
        return "\(prefix)：\(detail)"
    }
}

extension String {
    var trimmedNonEmpty: String? {
        let value = trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }
}
