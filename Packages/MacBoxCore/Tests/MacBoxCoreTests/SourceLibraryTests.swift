import XCTest
@testable import MacBoxCore

final class SourceLibraryTests: XCTestCase {
    private var tempDirectory: URL!

    override func setUpWithError() throws {
        tempDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacBoxLibraryTests-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        if let tempDirectory, FileManager.default.fileExists(atPath: tempDirectory.path) {
            try? FileManager.default.removeItem(at: tempDirectory)
        }
    }

    private let repoA = UUID(uuidString: "AAAAAAAA-0000-0000-0000-000000000001")!
    private let repoB = UUID(uuidString: "BBBBBBBB-0000-0000-0000-000000000002")!

    private func descriptor(
        repo: UUID,
        repoName: String = "仓",
        key: String,
        name: String,
        api: String,
        supported: Bool
    ) -> SiteDescriptor {
        SiteDescriptor(
            id: "\(repo.uuidString)|\(key)|\(api)|\(name)",
            configurationID: repo,
            configurationName: repoName,
            name: name,
            key: key,
            api: api,
            isSupported: supported
        )
    }

    // MARK: - Preferences persistence

    func testLibraryPreferencesPersistCollapseHideAndSortOrderAcrossReload() throws {
        let store = SourceLibraryStore(directoryURL: tempDirectory)
        let siteID = "\(repoA.uuidString)|z|csp_Z|Z"
        var prefs = SourceLibraryPreferences()
        prefs.sidebarCollapsed = true
        prefs.hiddenSiteIDs = [siteID]
        prefs.hiddenRepoIDs = [repoB]
        prefs.collapsedRepoIDs = [repoA]
        prefs.sortMode = .name
        prefs.siteOrderByRepo[repoA.uuidString] = [siteID, "second"]
        try store.save(prefs)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.fileURL.path))

        let reloaded = SourceLibraryStore(directoryURL: tempDirectory).load()
        XCTAssertEqual(reloaded, prefs)
        XCTAssertTrue(reloaded.sidebarCollapsed)
        XCTAssertEqual(reloaded.hiddenSiteIDs, [siteID])
        XCTAssertEqual(reloaded.hiddenRepoIDs, [repoB])
        XCTAssertEqual(reloaded.collapsedRepoIDs, [repoA])
        XCTAssertEqual(reloaded.sortMode, .name)
        XCTAssertEqual(reloaded.siteOrderByRepo[repoA.uuidString], [siteID, "second"])
    }

    func testAppearancePreferencesPersistAndDefaultForLegacyFiles() throws {
        let store = SourceLibraryStore(directoryURL: tempDirectory)
        var prefs = SourceLibraryPreferences()
        XCTAssertEqual(prefs.appearanceMode, .system)
        XCTAssertEqual(prefs.accentTheme, .blue)

        prefs.appearanceMode = .light
        prefs.accentTheme = .teal
        try store.save(prefs)
        let reloaded = SourceLibraryStore(directoryURL: tempDirectory).load()
        XCTAssertEqual(reloaded.appearanceMode, .light)
        XCTAssertEqual(reloaded.accentTheme, .teal)

        // Legacy library.json written before appearance prefs existed.
        try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
        try Data("{\"sidebarCollapsed\":true,\"sortMode\":\"name\"}".utf8).write(to: store.fileURL)
        let legacy = SourceLibraryStore(directoryURL: tempDirectory).load()
        XCTAssertTrue(legacy.sidebarCollapsed)
        XCTAssertEqual(legacy.sortMode, .name)
        XCTAssertEqual(legacy.appearanceMode, .system)
        XCTAssertEqual(legacy.accentTheme, .blue)
    }

    func testMissingOrCorruptPreferencesFallBackToDefaults() throws {
        let store = SourceLibraryStore(directoryURL: tempDirectory)
        XCTAssertEqual(store.load(), SourceLibraryPreferences())
        try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
        try Data("{broken".utf8).write(to: store.fileURL)
        XCTAssertEqual(store.load(), SourceLibraryPreferences())
    }

    // MARK: - Filtering / searching / sorting

    func testFilterModesApplyAvailabilityHiddenAndSearch() {
        let sites = [
            descriptor(repo: repoA, key: "a", name: "Alpha采集", api: "https://alpha.example.com/api.php/provide/vod/", supported: true),
            descriptor(repo: repoA, key: "b", name: "Beta影站", api: "csp_Beta", supported: false),
            descriptor(repo: repoA, key: "c", name: "Gamma采集", api: "https://gamma.example.com/api.php/provide/vod/", supported: true),
            descriptor(repo: repoA, key: "d", name: "Hidden影站", api: "https://hidden.example.com/api", supported: true)
        ]
        var prefs = SourceLibraryPreferences()
        prefs.hiddenSiteIDs = [sites[3].id]
        let parentMap: [UUID: UUID?] = [repoA: nil]

        let available = SourceLibraryQuery.filtered(
            sites,
            configurationID: repoA,
            preferences: prefs,
            parentMap: parentMap,
            filter: .available,
            query: ""
        )
        XCTAssertEqual(available.map(\.name), ["Alpha采集", "Gamma采集"])

        let all = SourceLibraryQuery.filtered(
            sites,
            configurationID: repoA,
            preferences: prefs,
            parentMap: parentMap,
            filter: .all,
            query: ""
        )
        XCTAssertEqual(all.map(\.name), ["Alpha采集", "Beta影站", "Gamma采集"])

        let unsupported = SourceLibraryQuery.filtered(
            sites,
            configurationID: repoA,
            preferences: prefs,
            parentMap: parentMap,
            filter: .unsupported,
            query: ""
        )
        XCTAssertEqual(unsupported.map(\.name), ["Beta影站"])

        let hidden = SourceLibraryQuery.filtered(
            sites,
            configurationID: repoA,
            preferences: prefs,
            parentMap: parentMap,
            filter: .hidden,
            query: ""
        )
        XCTAssertEqual(hidden.map(\.name), ["Hidden影站"])

        // Search by name
        let byName = SourceLibraryQuery.filtered(
            sites,
            configurationID: repoA,
            preferences: prefs,
            parentMap: parentMap,
            filter: .available,
            query: "gamma"
        )
        XCTAssertEqual(byName.map(\.name), ["Gamma采集"])

        // Search by domain / host
        let byDomain = SourceLibraryQuery.filtered(
            sites,
            configurationID: repoA,
            preferences: prefs,
            parentMap: parentMap,
            filter: .available,
            query: "alpha.example.com"
        )
        XCTAssertEqual(byDomain.map(\.name), ["Alpha采集"])
    }

    func testNameAndAvailabilitySorting() {
        let sites = [
            descriptor(repo: repoA, key: "z", name: "Zeta采集", api: "https://z.example.com/api", supported: true),
            descriptor(repo: repoA, key: "a", name: "Alpha采集", api: "csp_A", supported: false),
            descriptor(repo: repoA, key: "m", name: "Mid采集", api: "https://m.example.com/api", supported: true)
        ]
        var prefs = SourceLibraryPreferences()

        prefs.sortMode = .name
        let byName = SourceLibraryQuery.ordered(sites, configurationID: repoA, preferences: prefs)
        XCTAssertEqual(byName.map(\.name), ["Alpha采集", "Mid采集", "Zeta采集"])

        prefs.sortMode = .availability
        let byAvailability = SourceLibraryQuery.ordered(sites, configurationID: repoA, preferences: prefs)
        XCTAssertEqual(byAvailability.map(\.name), ["Mid采集", "Zeta采集", "Alpha采集"])
        XCTAssertEqual(byAvailability.map(\.isSupported), [true, true, false])
    }

    func testManualOrderMoveUpDownAndPersistenceAcrossNewEntries() throws {
        let sites = [
            descriptor(repo: repoA, key: "one", name: "One", api: "https://one.example.com/api", supported: true),
            descriptor(repo: repoA, key: "two", name: "Two", api: "https://two.example.com/api", supported: true),
            descriptor(repo: repoA, key: "three", name: "Three", api: "https://three.example.com/api", supported: true)
        ]
        var prefs = SourceLibraryPreferences()
        prefs.sortMode = .manual
        let visibleIDs = sites.map(\.id)
        let manualIDs = SourceLibraryQuery.manualIDs(for: sites, configurationID: repoA, preferences: prefs)

        let orderAfterDown = try XCTUnwrap(SourceLibraryQuery.reorderedIDs(
            moving: sites[0].id,
            direction: .down,
            visibleIDs: visibleIDs,
            currentManualIDs: manualIDs
        ))
        XCTAssertEqual(orderAfterDown, [sites[1].id, sites[0].id, sites[2].id])

        prefs.siteOrderByRepo[repoA.uuidString] = orderAfterDown
        let ordered = SourceLibraryQuery.ordered(sites, configurationID: repoA, preferences: prefs)
        XCTAssertEqual(ordered.map(\.name), ["Two", "One", "Three"])

        // Moving up from the bottom restores the original order.
        let movedUp = try XCTUnwrap(SourceLibraryQuery.reorderedIDs(
            moving: sites[2].id,
            direction: .up,
            visibleIDs: orderAfterDown,
            currentManualIDs: orderAfterDown
        ))
        XCTAssertEqual(movedUp, [sites[1].id, sites[2].id, sites[0].id])

        // Newly discovered site is appended after stored order.
        let newSite = descriptor(repo: repoA, key: "four", name: "Four", api: "https://four.example.com/api", supported: true)
        let withNew = SourceLibraryQuery.ordered(sites + [newSite], configurationID: repoA, preferences: prefs)
        XCTAssertEqual(withNew.map(\.name), ["Two", "One", "Three", "Four"])
    }

    // MARK: - Hiding repos / sites

    func testHidingRepoHidesDescendantsAndHiddenFilterReturnsNoSiteRows() {
        let childRepo = UUID(uuidString: "CCCCCCCC-0000-0000-0000-000000000003")!
        var prefs = SourceLibraryPreferences()
        prefs.hiddenRepoIDs = [repoA]
        let parentMap: [UUID: UUID?] = [repoA: nil, childRepo: repoA]

        XCTAssertEqual(
            SourceLibraryQuery.hidingRepoID(for: childRepo, preferences: prefs, parentMap: parentMap),
            repoA
        )
        XCTAssertTrue(SourceLibraryQuery.isRepoHidden(childRepo, preferences: prefs, parentMap: parentMap))

        let site = descriptor(repo: childRepo, key: "a", name: "子仓站点", api: "https://a.example.com/api", supported: true)
        let hiddenView = SourceLibraryQuery.filtered(
            [site],
            configurationID: childRepo,
            preferences: prefs,
            parentMap: parentMap,
            filter: .hidden,
            query: ""
        )
        XCTAssertTrue(hiddenView.isEmpty)
        let availableView = SourceLibraryQuery.filtered(
            [site],
            configurationID: childRepo,
            preferences: prefs,
            parentMap: parentMap,
            filter: .available,
            query: ""
        )
        XCTAssertTrue(availableView.isEmpty)
    }

    // MARK: - Default selection

    func testSelectionResolverPrefersLastUsableSiteAndFirstCompatible() {
        let candidates = [
            SelectionCandidate(id: "unsupported", isSupported: false, isHidden: false),
            SelectionCandidate(id: "firstCompat", isSupported: true, isHidden: false),
            SelectionCandidate(id: "savedCompat", isSupported: true, isHidden: false),
            SelectionCandidate(id: "hiddenCompat", isSupported: true, isHidden: true)
        ]

        // Restores saved compatible site.
        XCTAssertEqual(SiteSelectionResolver.initial(savedID: "savedCompat", candidates: candidates), "savedCompat")
        // Saved unsupported site is not restored while compatible sites exist.
        XCTAssertEqual(SiteSelectionResolver.initial(savedID: "unsupported", candidates: candidates), "firstCompat")
        // Saved hidden site is skipped.
        XCTAssertEqual(SiteSelectionResolver.initial(savedID: "hiddenCompat", candidates: candidates), "firstCompat")
        // No compatible sites: do not auto-select unsupported.
        let unsupportedOnly = [
            SelectionCandidate(id: "u1", isSupported: false, isHidden: false),
            SelectionCandidate(id: "u2", isSupported: false, isHidden: false)
        ]
        XCTAssertNil(SiteSelectionResolver.initial(savedID: "u1", candidates: unsupportedOnly))
        XCTAssertNil(SiteSelectionResolver.initial(savedID: nil, candidates: unsupportedOnly))
        XCTAssertNil(SiteSelectionResolver.initial(savedID: nil, candidates: []))
    }

    func testSelectionReconcileNeverAutoSelectsUnsupportedWhenCompatibleExists() {
        let candidates = [
            SelectionCandidate(id: "unsupported", isSupported: false, isHidden: false),
            SelectionCandidate(id: "firstCompat", isSupported: true, isHidden: false),
            SelectionCandidate(id: "savedCompat", isSupported: true, isHidden: false)
        ]
        // Current compatible selection is kept.
        XCTAssertEqual(
            SiteSelectionResolver.reconcile(currentID: "firstCompat", savedID: "savedCompat", candidates: candidates),
            "firstCompat"
        )
        // Current unsupported selection yields to a compatible site after config changes.
        XCTAssertEqual(
            SiteSelectionResolver.reconcile(currentID: "unsupported", savedID: nil, candidates: candidates),
            "firstCompat"
        )
        // Hidden current selection switches to next compatible.
        let withHiddenCurrent = [
            SelectionCandidate(id: "hidden", isSupported: true, isHidden: true),
            SelectionCandidate(id: "compat", isSupported: true, isHidden: false)
        ]
        XCTAssertEqual(
            SiteSelectionResolver.reconcile(currentID: "hidden", savedID: nil, candidates: withHiddenCurrent),
            "compat"
        )
        // Without compatible candidates, an explicit user-selected unsupported view is kept.
        let onlyUnsupported = [SelectionCandidate(id: "u", isSupported: false, isHidden: false)]
        XCTAssertEqual(
            SiteSelectionResolver.reconcile(currentID: "u", savedID: nil, candidates: onlyUnsupported),
            "u"
        )
        XCTAssertNil(SiteSelectionResolver.reconcile(currentID: nil, savedID: nil, candidates: onlyUnsupported))
    }

    func testNextCompatibleAfterHidingCurrentWrapsAroundAndSkipsUnsupported() {
        let candidates = [
            SelectionCandidate(id: "u1", isSupported: false, isHidden: false),
            SelectionCandidate(id: "a", isSupported: true, isHidden: true),
            SelectionCandidate(id: "b", isSupported: true, isHidden: false),
            SelectionCandidate(id: "c", isSupported: false, isHidden: false),
            SelectionCandidate(id: "d", isSupported: true, isHidden: false)
        ]
        // Hiding current "a": next usable compatible is b.
        let afterA = candidates.map { candidate in
            candidate.id == "a" ? SelectionCandidate(id: "a", isSupported: candidate.isSupported, isHidden: true) : candidate
        }
        XCTAssertEqual(SiteSelectionResolver.nextCompatible(after: "a", candidates: afterA), "b")
        // After last compatible wraps to first usable compatible.
        let afterD = candidates.map { candidate in
            candidate.id == "d" ? SelectionCandidate(id: "d", isSupported: candidate.isSupported, isHidden: true) : candidate
        }
        XCTAssertEqual(SiteSelectionResolver.nextCompatible(after: "d", candidates: afterD), "b")
        // No compatible sites -> nil.
        let onlyUnsupported = candidates.filter { !$0.isSupported }
        XCTAssertNil(SiteSelectionResolver.nextCompatible(after: "u1", candidates: onlyUnsupported))
    }
}
