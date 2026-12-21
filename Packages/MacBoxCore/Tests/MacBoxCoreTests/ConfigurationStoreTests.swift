import XCTest
@testable import MacBoxCore

final class ConfigurationStoreTests: XCTestCase {
    private var tempDirectory: URL!

    override func setUpWithError() throws {
        tempDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacBoxCoreTests-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDownWithError() throws {
        if let tempDirectory, FileManager.default.fileExists(atPath: tempDirectory.path) {
            try? FileManager.default.removeItem(at: tempDirectory)
        }
    }

    func testMissingStateReturnsEmpty() throws {
        let store = ConfigurationStore(directoryURL: tempDirectory)
        let state = try store.load()
        XCTAssertTrue(state.configurations.isEmpty)
        XCTAssertNil(state.selection)
    }

    func testSaveAndReloadRoundTripPersistsConfigsFlagsAndSelection() throws {
        let store = ConfigurationStore(directoryURL: tempDirectory)
        let configID = UUID()
        let raw = #"{"name":"测试","sites":[{"key":"a","name":"A","type":1,"api":"https://example.com/api.php/provide/vod/"}]}"#
        let config = StoredConfiguration(
            id: configID,
            name: "测试",
            origin: .remote(url: "https://config.example.com/tvbox.json"),
            enabled: false,
            rawContent: raw,
            addedAt: Date(timeIntervalSince1970: 1_700_000_000),
            updatedAt: Date(timeIntervalSince1970: 1_700_000_100),
            lastRefreshError: "上次刷新失败"
        )
        let local = StoredConfiguration(
            name: "本地配置",
            origin: .local(fileName: "local.json"),
            enabled: true,
            rawContent: #"{"sites":[]}"#,
            addedAt: Date(timeIntervalSince1970: 1_700_000_200),
            updatedAt: Date(timeIntervalSince1970: 1_700_000_200)
        )
        let state = PersistedState(
            configurations: [config, local],
            selection: SiteSelection(configurationID: configID, siteKey: "a", siteAPI: "https://example.com/api.php/provide/vod/", categoryID: "1"),
            categoryBySite: ["\(configID.uuidString)|a": "1"]
        )
        try store.save(state)
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.stateFileURL.path))

        let loaded = try ConfigurationStore(directoryURL: tempDirectory).load()
        XCTAssertEqual(loaded, state)
        XCTAssertEqual(loaded.configurations[0].lastRefreshError, "上次刷新失败")
        XCTAssertFalse(loaded.configurations[0].enabled)
        XCTAssertEqual(loaded.configurations[1].origin, .local(fileName: "local.json"))
        XCTAssertEqual(try loaded.configurations[0].parsedConfig().sites.count, 1)
    }

    func testCorruptStateThrows() throws {
        let store = ConfigurationStore(directoryURL: tempDirectory)
        try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
        try Data("{not valid state".utf8).write(to: store.stateFileURL)
        XCTAssertThrowsError(try store.load()) { error in
            guard case ConfigurationStoreError.corruptState = error else {
                return XCTFail("Expected corruptState, got \(error)")
            }
        }
    }

    func testEmptyStateFileThrowsCorrupt() throws {
        let store = ConfigurationStore(directoryURL: tempDirectory)
        try FileManager.default.createDirectory(at: tempDirectory, withIntermediateDirectories: true)
        try Data().write(to: store.stateFileURL)
        XCTAssertThrowsError(try store.load()) { error in
            XCTAssertEqual(error as? ConfigurationStoreError, .corruptState("文件为空"))
        }
    }
}
