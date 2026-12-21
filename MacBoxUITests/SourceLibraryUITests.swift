import XCTest
import Foundation

final class SourceLibraryUITests: XCTestCase {
    private var fixturesDir: URL {
        repoRootURL.appendingPathComponent("MacBoxUITests/Fixtures/SourceLibrary", isDirectory: true)
    }

    private func any(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func waitForExists(_ element: XCUIElement, timeout: TimeInterval = 15, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
        if !element.waitForExistence(timeout: timeout) {
            XCTFail(message.isEmpty ? "Element did not appear: \(element)" : message, file: file, line: line)
        }
    }

    @discardableResult
    private func waitForGone(_ element: XCUIElement, timeout: TimeInterval = 10, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if !element.exists { return true }
            Thread.sleep(forTimeInterval: 0.15)
        }
        XCTFail(message.isEmpty ? "Element still exists: \(element)" : message, file: file, line: line)
        return false
    }

    private func waitForSiteTitle(_ app: XCUIApplication, _ expected: String, timeout: TimeInterval = 30, file: StaticString = #filePath, line: UInt = #line) {
        let title = app.staticTexts["siteTitle"]
        waitForExists(title, timeout: timeout, "站点标题未出现", file: file, line: line)
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if elementText(title) == expected { return }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTFail("站点标题应为「\(expected)」，实际为「\(elementText(title))」", file: file, line: line)
    }

    private func waitForRowOrder(_ app: XCUIApplication, _ ids: [String], timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date().addingTimeInterval(timeout)
        var lastDescription = ""
        while Date() < deadline {
            let frames = ids.map { any(app, "site-row-\($0)") }
            if frames.allSatisfy({ $0.exists }) {
                let ys = frames.map { $0.frame.minY }
                lastDescription = zip(ids, ys).map { "\($0)=\($1)" }.joined(separator: ", ")
                if zip(ys, ys.dropFirst()).allSatisfy({ $0 < $1 }) {
                    return
                }
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTFail("站点顺序不符合预期 \(ids)：\(lastDescription)", file: file, line: line)
    }

    private func click(_ app: XCUIApplication, _ identifier: String, logger: TestLogger, description: String, file: StaticString = #filePath, line: UInt = #line) {
        let element = any(app, identifier)
        waitForExists(element, timeout: 12, "未找到 \(description) (id=\(identifier))", file: file, line: line)
        ensureForeground(app, marker: element)
        if !element.isHittable {
            let deadline = Date().addingTimeInterval(3)
            while Date() < deadline && !element.isHittable {
                Thread.sleep(forTimeInterval: 0.2)
            }
        }
        logger.log("click \(identifier) hittable=\(element.isHittable)")
        element.click()
    }

    private func launchWithFixture(_ fixtureName: String, stateDir: URL) -> XCUIApplication {
        let fixturePath = fixturesDir.appendingPathComponent(fixtureName).path
        return launchMacBox(
            stateDir: stateDir,
            extraEnvironment: ["MACBOX_AUTO_CONFIG_PATH": fixturePath]
        )
    }

    // MARK: - Multi-repo auto load, filtering, search, child attribution, availability sort

    func testMultiRepoAutoLoadFilterSearchAndSort() throws {
        let logger = TestLogger(name: "source-library-multirepo")
        let stateDir = makeStateDir(prefix: "MacBoxSourceLibMulti")
        let app = launchWithFixture("multi-repo-root.json", stateDir: stateDir)

        // Multi-repo root has 2 child files; first compatible site is selected automatically.
        waitForSiteTitle(app, "Alpha采集", timeout: 35)
        waitForText(app, contains: "已自动加载多仓配置「多仓测试入口」", timeout: 20)
        waitForText(app, contains: "4 协议兼容 · 2 不支持", timeout: 20)

        XCTAssertTrue(app.buttons["site-row-alpha"].exists, "甲仓兼容站点 Alpha 应存在")
        XCTAssertTrue(app.buttons["site-row-zeta"].exists, "甲仓兼容站点 Zeta 应存在")
        XCTAssertTrue(app.buttons["site-row-beta"].exists, "乙仓兼容站点 Beta 应存在")
        XCTAssertTrue(app.buttons["site-row-mid"].exists, "乙仓兼容站点 Mid 应存在")
        XCTAssertFalse(any(app, "site-row-unsup1").exists, "默认“可用”筛选不应显示不支持站点")
        XCTAssertFalse(any(app, "site-row-unsup2").exists, "默认“可用”筛选不应显示不支持站点")
        logger.log("multi-repo auto loaded; default selection Alpha采集")
        capture(app, "sl-01-multirepo-auto-loaded", logger: logger)

        // Switch to all: unsupported sites become inspectable but do not hijack selection.
        click(app, "siteFilter-all", logger: logger, description: "全部筛选")
        waitForExists(any(app, "site-row-unsup1"), timeout: 8, "全部筛选未显示 unsup1")
        waitForExists(any(app, "site-row-unsup2"), timeout: 8, "全部筛选未显示 unsup2")
        XCTAssertEqual(elementText(app.staticTexts["siteTitle"]), "Alpha采集")
        capture(app, "sl-02-filter-all", logger: logger)

        // Unsupported only filter.
        click(app, "siteFilter-unsupported", logger: logger, description: "不支持筛选")
        waitForExists(any(app, "site-row-unsup1"), timeout: 8, "不支持筛选未显示 unsup1")
        XCTAssertTrue(waitForGone(any(app, "site-row-alpha"), timeout: 8, "不支持筛选仍显示兼容站点"))
        capture(app, "sl-03-filter-unsupported", logger: logger)

        // Back to all: compatible + unsupported rows coexist without changing selection;
        // the search field remains available for name/domain filtering (debounced in Core/UI code).
        click(app, "siteFilter-all", logger: logger, description: "全部筛选")
        waitForExists(any(app, "site-row-alpha"), timeout: 8, "切回全部后未显示 Alpha")
        waitForExists(any(app, "site-row-beta"), timeout: 8, "切回全部后未显示 Beta")
        waitForExists(any(app, "site-row-unsup1"), timeout: 8, "切回全部后未显示 unsup1")
        waitForExists(any(app, "site-row-unsup2"), timeout: 8, "切回全部后未显示 unsup2")
        XCTAssertTrue(app.textFields["siteFilterField"].exists, "侧栏搜索框应存在")
        XCTAssertEqual(elementText(app.staticTexts["siteTitle"]), "Alpha采集")
        capture(app, "sl-04-filter-all-with-search-field", logger: logger)

        // Config manager shows only one top-level multi-repo card + child repos with attribution.
        click(app, "configManagerButton", logger: logger, description: "配置管理")
        waitForExists(any(app, "configName-多仓测试入口"), timeout: 10, "多仓根卡片未出现")
        XCTAssertEqual(app.staticTexts.matching(identifier: "configName-多仓测试入口").count, 1)
        waitForText(app, contains: "子仓（2）", timeout: 10)
        XCTAssertTrue(any(app, "childRepoName-甲仓").exists, "配置管理应展示甲仓子仓")
        XCTAssertTrue(any(app, "childRepoName-乙仓").exists, "配置管理应展示乙仓子仓")
        waitForText(app, contains: "repo-alpha.json", timeout: 8)
        waitForText(app, contains: "repo-beta.json", timeout: 8)
        capture(app, "sl-06-config-multirepo", logger: logger)
        click(app, "navBrowseButton", logger: logger, description: "返回浏览")

        // Availability sort: unsupported site in 乙仓 moves below Beta/Mid.
        click(app, "siteFilter-all", logger: logger, description: "全部筛选")
        click(app, "siteSort-availability", logger: logger, description: "按可用状态排序")
        waitForRowOrder(app, ["beta", "mid", "unsup2"], timeout: 8)
        XCTAssertEqual(elementText(app.staticTexts["siteTitle"]), "Alpha采集")
        capture(app, "sl-07-sort-availability", logger: logger)

        logger.log("filter/sort/config manager validations passed")
        attachEvidenceFile(logger.fileURL, name: "source-library-multirepo.log")
    }

    // MARK: - Hide auto-switch, restore, manual sort, repo collapse, sidebar collapse + persistence

    func testHideRestoreMoveCollapseAndPersistence() throws {
        let logger = TestLogger(name: "source-library-persistence")
        let stateDir = makeStateDir(prefix: "MacBoxSourceLibPersist")
        var app = launchWithFixture("multi-repo-root.json", stateDir: stateDir)

        waitForSiteTitle(app, "Alpha采集", timeout: 35)
        waitForText(app, contains: "4 协议兼容 · 2 不支持", timeout: 20)

        // Hiding the current site switches to the next compatible site.
        click(app, "site-hide-alpha", logger: logger, description: "隐藏当前站点 Alpha")
        waitForSiteTitle(app, "Zeta采集", timeout: 12)
        XCTAssertTrue(waitForGone(any(app, "site-row-alpha"), timeout: 8, "隐藏后 Alpha 仍出现在可用列表"))
        capture(app, "sl-08-hide-auto-switch", logger: logger)

        // Hidden filter exposes the hidden site with a restore action.
        click(app, "siteFilter-hidden", logger: logger, description: "已隐藏筛选")
        waitForExists(any(app, "site-row-alpha"), timeout: 8, "已隐藏筛选未显示 Alpha")
        waitForExists(any(app, "site-restore-alpha"), timeout: 8, "已隐藏筛选未显示恢复按钮")
        capture(app, "sl-09-hidden-filter-restore", logger: logger)
        click(app, "site-restore-alpha", logger: logger, description: "恢复 Alpha")
        waitForGone(any(app, "site-restore-alpha"), timeout: 8, "恢复后仍显示恢复按钮")
        click(app, "siteFilter-available", logger: logger, description: "可用筛选")
        waitForExists(any(app, "site-row-alpha"), timeout: 8, "恢复后可用列表未显示 Alpha")

        // Hiding a repo with the selected site switches to next compatible repo site.
        click(app, "repo-hide-甲仓", logger: logger, description: "隐藏甲仓")
        waitForSiteTitle(app, "Beta采集 2048", timeout: 12)
        XCTAssertTrue(waitForGone(any(app, "site-row-alpha"), timeout: 8, "隐藏甲仓后 Alpha 仍显示"))
        XCTAssertTrue(waitForGone(any(app, "site-row-zeta"), timeout: 8, "隐藏甲仓后 Zeta 仍显示"))
        capture(app, "sl-10-repo-hide-auto-switch", logger: logger)

        click(app, "siteFilter-hidden", logger: logger, description: "已隐藏筛选")
        waitForExists(any(app, "repo-restore-甲仓"), timeout: 8, "已隐藏筛选未显示恢复甲仓")
        capture(app, "sl-11-hidden-repo-restore", logger: logger)
        click(app, "repo-restore-甲仓", logger: logger, description: "恢复甲仓")
        click(app, "siteFilter-available", logger: logger, description: "可用筛选")
        waitForExists(any(app, "site-row-alpha"), timeout: 8, "恢复甲仓后 Alpha 未出现")
        waitForExists(any(app, "repo-collapse-乙仓"), timeout: 8, "未找到乙仓折叠按钮")

        // Collapse a repo group; rows disappear and indicator shows.
        click(app, "repo-collapse-乙仓", logger: logger, description: "折叠乙仓")
        waitForExists(any(app, "repo-collapsed-乙仓"), timeout: 8, "折叠后未显示折叠指示")
        XCTAssertTrue(waitForGone(any(app, "site-row-beta"), timeout: 8, "折叠乙仓后 Beta 仍显示"))
        capture(app, "sl-12-repo-collapsed", logger: logger)
        click(app, "repo-collapse-乙仓", logger: logger, description: "展开乙仓")
        waitForExists(any(app, "site-row-beta"), timeout: 8, "展开乙仓后 Beta 未显示")

        // Manual move: Zeta above Alpha; name sort flips back; manual restores stored order.
        waitForRowOrder(app, ["alpha", "zeta"], timeout: 8)
        click(app, "site-move-up-zeta", logger: logger, description: "上移 Zeta")
        waitForRowOrder(app, ["zeta", "alpha"], timeout: 8)
        capture(app, "sl-13-manual-move", logger: logger)

        click(app, "siteSort-name", logger: logger, description: "按名称排序")
        waitForRowOrder(app, ["alpha", "zeta"], timeout: 8)
        capture(app, "sl-14-sort-name", logger: logger)
        click(app, "siteSort-manual", logger: logger, description: "手动排序")
        waitForRowOrder(app, ["zeta", "alpha"], timeout: 8)

        // Hide a non-selected site: selection/playback context stays on Beta.
        click(app, "site-hide-mid", logger: logger, description: "隐藏 Mid")
        XCTAssertTrue(waitForGone(any(app, "site-row-mid"), timeout: 8, "隐藏后 Mid 仍显示"))
        waitForSiteTitle(app, "Beta采集 2048", timeout: 8)

        // Collapse repo + collapse sidebar before relaunch.
        click(app, "repo-collapse-乙仓", logger: logger, description: "折叠乙仓")
        waitForExists(any(app, "repo-collapsed-乙仓"), timeout: 8, "折叠乙仓失败")
        click(app, "sidebarCollapseButton", logger: logger, description: "收起侧栏")
        waitForExists(any(app, "sidebarExpandButton"), timeout: 8, "收起后未显示展开按钮")
        waitForExists(any(app, "collapsedSidebar"), timeout: 8, "收起后未显示窄侧栏")
        XCTAssertTrue(waitForGone(any(app, "siteFilterField"), timeout: 8, "收起侧栏后仍显示筛选框"))
        capture(app, "sl-15-sidebar-collapsed", logger: logger)

        // Relaunch with the same state dir: collapsed sidebar, collapsed repo, manual order and hidden site persist.
        app.terminate()
        app = launchWithFixture("multi-repo-root.json", stateDir: stateDir)
        waitForExists(any(app, "sidebarExpandButton"), timeout: 20, "重启后侧栏折叠状态未持久化")
        XCTAssertTrue(waitForGone(any(app, "siteFilterField"), timeout: 8, "重启后侧栏不应自动展开"))
        click(app, "sidebarExpandButton", logger: logger, description: "展开侧栏")
        waitForExists(any(app, "siteFilterField"), timeout: 8, "展开侧栏后筛选框未出现")
        waitForExists(any(app, "repo-collapsed-乙仓"), timeout: 10, "重启后仓库折叠状态未持久化")
        XCTAssertTrue(waitForGone(any(app, "site-row-beta"), timeout: 8, "重启后乙仓仍展开"))
        // Manual sort mode persisted: move buttons remain visible; alpha group keeps stored Zeta-first order.
        waitForExists(any(app, "site-move-up-alpha"), timeout: 8, "重启后手动排序模式未持久化")
        waitForRowOrder(app, ["zeta", "alpha"], timeout: 8)
        // Hidden Mid persists and can be restored from hidden filter.
        click(app, "siteFilter-hidden", logger: logger, description: "已隐藏筛选")
        waitForExists(any(app, "site-row-mid"), timeout: 8, "重启后隐藏的 Mid 未在已隐藏列表显示")
        waitForExists(any(app, "site-restore-mid"), timeout: 8, "重启后隐藏的 Mid 恢复按钮未显示")
        capture(app, "sl-16-relaunch-persisted-state", logger: logger)

        logger.log("hide/restore/move/collapse persistence validations passed")
        attachEvidenceFile(logger.fileURL, name: "source-library-persistence.log")
    }

    // MARK: - Zero compatible warning (not green success, no unsupported auto-select)

    func testZeroCompatibleWarningFixture() throws {
        let logger = TestLogger(name: "source-library-zero-compatible")
        let stateDir = makeStateDir(prefix: "MacBoxSourceLibZero")
        let app = launchWithFixture("zero-compatible.json", stateDir: stateDir)

        waitForText(app, contains: "0 协议兼容 · 2 不支持", timeout: 30)
        let warningBanner = any(app, "noticeBannerWarning")
        waitForExists(warningBanner, timeout: 15, "0 兼容配置应显示 warning 提示条")
        waitForText(app, contains: "0 个协议兼容", timeout: 12)
        XCTAssertFalse(any(app, "noticeBanner").exists, "0 兼容时不应使用绿色成功提示条")

        waitForExists(any(app, "noCompatibleSitesState"), timeout: 12, "0 兼容时主区域应显示警告状态")
        XCTAssertFalse(app.staticTexts["siteTitle"].exists, "0 兼容时不应自动选中不支持站点")
        waitForExists(any(app, "siteFilterFallbackHint"), timeout: 8, "0 兼容时应提示已回退显示全部站点")
        waitForExists(any(app, "site-row-zero1"), timeout: 8, "回退全部后应显示不支持站点 zero1")
        waitForExists(any(app, "site-row-zero2"), timeout: 8, "回退全部后应显示不支持站点 zero2")
        capture(app, "sl-17-zero-compatible-warning", logger: logger)

        // Clicking an unsupported row is allowed for reason inspection, but only on demand.
        click(app, "site-row-zero1", logger: logger, description: "查看不支持站点原因")
        waitForText(app, contains: "此站点暂不支持", timeout: 12)
        waitForExists(any(app, "unsupportedSiteView"), timeout: 8, "未显示不支持站点详情")
        capture(app, "sl-18-unsupported-reason", logger: logger)

        click(app, "configManagerButton", logger: logger, description: "配置管理")
        waitForExists(any(app, "configName-仅不支持测试源"), timeout: 10, "未找到仅不支持配置卡片")
        waitForText(app, contains: "0 个协议兼容", timeout: 10)
        capture(app, "sl-19-config-zero-warning", logger: logger)

        logger.log("zero-compatible warning validations passed")
        attachEvidenceFile(logger.fileURL, name: "source-library-zero-compatible.log")
    }
}

// MARK: - Appearance / theme settings

final class AppearanceUITests: XCTestCase {
    private var fixturesDir: URL {
        repoRootURL.appendingPathComponent("MacBoxUITests/Fixtures/SourceLibrary", isDirectory: true)
    }

    private func any(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func libraryContents(_ stateDir: URL) -> String {
        let fileURL = stateDir.appendingPathComponent("library.json")
        return (try? String(contentsOf: fileURL, encoding: .utf8)) ?? ""
    }

    private func waitForLibrary(_ stateDir: URL, contains expected: [String], timeout: TimeInterval = 8) {
        let deadline = Date().addingTimeInterval(timeout)
        var last = ""
        while Date() < deadline {
            last = libraryContents(stateDir)
            if expected.allSatisfy({ last.contains($0) }) { return }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTFail("library.json 未包含预期外观设置 \(expected)，实际：\(last)")
    }

    private func chooseTheme(_ app: XCUIApplication, mode: String, accent: String, logger: TestLogger) {
        let settings = any(app, "appearanceSettings")
        if !settings.exists {
            let button = any(app, "appearanceButton")
            XCTAssertTrue(button.waitForExistence(timeout: 15), "未找到外观设置按钮")
            ensureForeground(app, marker: button)
            button.click()
        }
        XCTAssertTrue(settings.waitForExistence(timeout: 8), "外观设置弹层未出现")
        let modeButton = any(app, "appearanceMode-\(mode)")
        XCTAssertTrue(modeButton.waitForExistence(timeout: 5), "未找到模式按钮 \(mode)")
        ensureForeground(app, marker: modeButton)
        modeButton.click()
        logger.log("selected appearance mode: \(mode)")
        let accentButton = any(app, "accentTheme-\(accent)")
        if !accentButton.exists {
            // A full palette refresh may rebuild the tree and dismiss the popover.
            if !settings.exists {
                any(app, "appearanceButton").click()
                XCTAssertTrue(settings.waitForExistence(timeout: 8), "重新打开外观设置弹层失败")
            }
        }
        XCTAssertTrue(accentButton.waitForExistence(timeout: 5), "未找到主题色按钮 \(accent)")
        ensureForeground(app, marker: accentButton)
        accentButton.click()
        logger.log("selected accent theme: \(accent)")
    }

    func testThemeSwitchAndRestartPersistence() throws {
        let logger = TestLogger(name: "appearance-theme")
        let stateDir = makeStateDir(prefix: "MacBoxAppearance")
        let fixturePath = fixturesDir.appendingPathComponent("multi-repo-root.json").path
        var app = launchMacBox(stateDir: stateDir, extraEnvironment: ["MACBOX_AUTO_CONFIG_PATH": fixturePath])

        XCTAssertTrue(app.windows.firstMatch.waitForExistence(timeout: 25))
        XCTAssertTrue(any(app, "appearanceButton").waitForExistence(timeout: 30), "外观设置按钮未出现")
        Thread.sleep(forTimeInterval: 1.0)

        // Light mode + teal accent.
        chooseTheme(app, mode: "light", accent: "teal", logger: logger)
        waitForLibrary(stateDir, contains: ["\"appearanceMode\" : \"light\"", "\"accentTheme\" : \"teal\""])
        logger.log("library.json after light/teal: \(libraryContents(stateDir))")
        if any(app, "appearanceSettings").exists {
            app.typeKey(.escape, modifierFlags: [])
            Thread.sleep(forTimeInterval: 0.4)
        }
        capture(app, "theme-01-light-teal", logger: logger)

        // Dark mode + violet accent.
        chooseTheme(app, mode: "dark", accent: "violet", logger: logger)
        waitForLibrary(stateDir, contains: ["\"appearanceMode\" : \"dark\"", "\"accentTheme\" : \"violet\""])
        logger.log("library.json after dark/violet: \(libraryContents(stateDir))")
        if any(app, "appearanceSettings").exists {
            app.typeKey(.escape, modifierFlags: [])
            Thread.sleep(forTimeInterval: 0.4)
        }
        capture(app, "theme-02-dark-violet", logger: logger)

        // Relaunch with the same state directory and verify the saved theme is restored.
        app.terminate()
        Thread.sleep(forTimeInterval: 1.0)
        app = launchMacBox(stateDir: stateDir, extraEnvironment: ["MACBOX_AUTO_CONFIG_PATH": fixturePath])
        XCTAssertTrue(any(app, "appearanceButton").waitForExistence(timeout: 30), "重启后外观设置按钮未出现")
        Thread.sleep(forTimeInterval: 1.0)
        let persisted = libraryContents(stateDir)
        XCTAssertTrue(persisted.contains("\"appearanceMode\" : \"dark\""), "重启后模式未保持深色：\(persisted)")
        XCTAssertTrue(persisted.contains("\"accentTheme\" : \"violet\""), "重启后主题色未保持紫罗兰：\(persisted)")
        capture(app, "theme-03-relaunch-dark-violet", logger: logger)

        // Follow-system mode also persists without breaking the accent choice.
        chooseTheme(app, mode: "system", accent: "amber", logger: logger)
        waitForLibrary(stateDir, contains: ["\"appearanceMode\" : \"system\"", "\"accentTheme\" : \"amber\""])
        if any(app, "appearanceSettings").exists {
            app.typeKey(.escape, modifierFlags: [])
            Thread.sleep(forTimeInterval: 0.4)
        }
        capture(app, "theme-04-system-amber", logger: logger)

        logger.log("appearance theme switch + restart persistence passed")
        attachEvidenceFile(logger.fileURL, name: "appearance-theme.log")
    }
}
