import XCTest

final class MacBoxUITests: XCTestCase {
    func testSmokeLaunchAutoLoadsRealSources() throws {
        let stateDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("MacBoxUISmoke-\(UUID().uuidString)", isDirectory: true)
        let app = XCUIApplication()
        app.launchEnvironment["MACBOX_STATE_DIR"] = stateDir.path
        app.launchArguments += ["-ApplePersistenceIgnoreState", "YES"]
        app.launch()
        XCTAssertTrue(app.windows.firstMatch.waitForExistence(timeout: 20), "MacBox window did not appear")
        app.activate()
        XCTAssertTrue(app.staticTexts["siteTitle"].waitForExistence(timeout: 25), "Auto-loaded real site title missing.\n\(app.debugDescription)")
        XCTAssertTrue(app.buttons["site-row-taopian"].exists)
        XCTAssertFalse(app.buttons["onboardingImportButton"].exists, "Auto-loaded app should not show import onboarding")
    }
}
