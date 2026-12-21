import XCTest
import Foundation

final class MainFlowUITests: XCTestCase {
    private func any(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    private func elements(prefix: String, app: XCUIApplication, type: XCUIElement.ElementType = .button) -> XCUIElementQuery {
        app.descendants(matching: type).matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix))
    }

    private func waitForSiteLoaded(_ app: XCUIApplication, siteTitle: String, logger: TestLogger) {
        let title = app.staticTexts["siteTitle"]
        waitFor(title, timeout: 30, "站点标题未出现", app: app)
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline && elementText(title) != siteTitle {
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTAssertEqual(elementText(title), siteTitle)
        logger.log("real site loaded: \(elementText(title))")
    }

    private func waitForVideoCards(_ app: XCUIApplication, timeout: TimeInterval = 30, logger: TestLogger) -> Int {
        let cards = elements(prefix: "video-card-", app: app)
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if cards.count > 0 { break }
            Thread.sleep(forTimeInterval: 0.3)
        }
        let count = cards.count
        XCTAssertGreaterThan(count, 0, "真实源未返回任何影片卡片。层级：\(app.debugDescription)")
        logger.log("video cards loaded: \(count)")
        return count
    }

    private func clickWhenReady(_ element: XCUIElement, app: XCUIApplication, logger: TestLogger, description: String) {
        waitFor(element, timeout: 20, "未找到 \(description)", app: app)
        ensureForeground(app, marker: element)
        if !element.isHittable {
            logger.log("\(description) not hittable, attempting scroll")
            let scrollViews = app.scrollViews
            for index in 0..<min(scrollViews.count, 4) {
                let scroll = scrollViews.element(boundBy: index)
                if scroll.exists && scroll.isHittable {
                    scroll.scroll(byDeltaX: 0, deltaY: -240)
                    Thread.sleep(forTimeInterval: 0.3)
                }
            }
        }
        element.click()
    }

    private func typeTextReliably(_ app: XCUIApplication, field: XCUIElement, text: String, logger: TestLogger, clearFirst: Bool = false) {
        ensureForeground(app, marker: field)
        for _ in 0..<4 {
            if elementText(field) == text { return }
            ensureForeground(app, marker: field)
            field.click()
            let current = elementText(field)
            if clearFirst || !current.isEmpty {
                app.typeKey("a", modifierFlags: [.command])
            }
            app.typeText(text)
            Thread.sleep(forTimeInterval: 0.6)
        }
        logger.log("field value after typing: '\(elementText(field))' expected '\(text)'")
        XCTAssertEqual(elementText(field), text, "输入框内容不匹配")
    }

    private func progressSeconds(_ app: XCUIApplication) -> Double {
        let text = elementText(app.staticTexts["playbackProgress"])
        let elapsedPart = text.components(separatedBy: "/").first?.trimmingCharacters(in: .whitespaces) ?? ""
        let pieces = elapsedPart.split(separator: ":").compactMap { Double($0) }
        var seconds = 0.0
        for piece in pieces { seconds = seconds * 60 + piece }
        return seconds
    }

    private func waitForProgress(
        _ app: XCUIApplication,
        timeout: TimeInterval = 15,
        description: String,
        logger: TestLogger,
        predicate: @escaping (Double) -> Bool,
        file: StaticString = #filePath,
        line: UInt = #line
    ) -> Double {
        let deadline = Date().addingTimeInterval(timeout)
        var last = 0.0
        var lastText = ""
        while Date() < deadline {
            if app.staticTexts["playbackProgress"].exists {
                last = progressSeconds(app)
                lastText = elementText(app.staticTexts["playbackProgress"])
                if predicate(last) {
                    logger.log("\(description): \(lastText)")
                    return last
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("播放进度未满足条件（\(description)），最后进度：'\(lastText)'", file: file, line: line)
        return last
    }

    private func pressKey(_ app: XCUIApplication, _ key: XCUIKeyboardKey, marker: XCUIElement, _ label: String, logger: TestLogger) {
        ensureForeground(app, marker: marker)
        app.typeKey(key, modifierFlags: [])
        logger.log("key pressed: \(label)")
    }

    private func pressCharKey(_ app: XCUIApplication, _ key: String, marker: XCUIElement, _ label: String, logger: TestLogger) {
        ensureForeground(app, marker: marker)
        app.typeKey(key, modifierFlags: [])
        logger.log("key pressed: \(label)")
    }

    private func waitForTitle(_ element: XCUIElement, contains text: String, timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) {
        let deadline = Date().addingTimeInterval(timeout)
        var last = ""
        while Date() < deadline {
            if element.exists {
                last = element.title
                if last.contains(text) { return }
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTFail("Timed out waiting for title of \(element) to contain '\(text)', actual='\(last)'", file: file, line: line)
    }

    private func chooseSpeed(_ rateLabel: String, app: XCUIApplication, logger: TestLogger) {
        let speed = any(app, "speedButton")
        waitFor(speed, timeout: 10, "未找到倍速菜单", app: app)
        ensureForeground(app, marker: speed)
        speed.click()
        Thread.sleep(forTimeInterval: 0.5)
        let queries: [XCUIElementQuery] = [
            app.menuItems,
            app.buttons,
            app.descendants(matching: .any)
        ]
        let predicate = NSPredicate(format: "label == %@ OR title == %@", rateLabel, rateLabel)
        var picked = false
        let deadline = Date().addingTimeInterval(4)
        while Date() < deadline && !picked {
            for query in queries {
                let item = query.matching(predicate).firstMatch
                if item.exists {
                    logger.log("choosing speed option \(rateLabel)")
                    item.click()
                    picked = true
                    break
                }
            }
            if !picked { Thread.sleep(forTimeInterval: 0.2) }
        }
        XCTAssertTrue(picked, "未找到倍速选项 \(rateLabel)，层级：\(app.debugDescription)")
        waitForTitle(speed, contains: rateLabel, timeout: 6)
        logger.log("speed title now: \(speed.title)")
    }

    private func waitPlayerEpisode(_ app: XCUIApplication, contains text: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
        waitForLabel(app.staticTexts["playerEpisodeLabel"], contains: text, timeout: timeout, file: file, line: line)
    }

    // MARK: - Core real-source flow: search -> detail -> lines -> episodes -> real playback -> playback controls

    func testRealSourceCorePlaybackFlow() throws {
        let logger = TestLogger(name: "real-source-core-playback")
        let stateDir = makeStateDir(prefix: "MacBoxRealCore")
        let app = launchMacBox(stateDir: stateDir)

        // 1. Auto-loaded default real sources, no import/config dialog.
        waitForSiteLoaded(app, siteTitle: "淘片采集", logger: logger)
        let initialCards = waitForVideoCards(app, logger: logger)
        XCTAssertFalse(app.buttons["onboardingImportButton"].exists, "已自动加载真实源时不应显示导入引导")
        XCTAssertTrue(app.buttons["site-row-taopian"].exists)
        XCTAssertTrue(app.buttons["site-row-huya"].exists)
        XCTAssertTrue(app.buttons["site-row-360zy"].exists)
        logger.log("auto-loaded 3 real sites; initial page cards=\(initialCards)")
        capture(app, "real-01-auto-loaded-browse", logger: logger)

        // 2. Switch to the second real category tab.
        let categoryTabs = elements(prefix: "category-", app: app)
        waitFor(categoryTabs.firstMatch, timeout: 15, "真实源分类 tab 未加载", app: app)
        let tabCount = categoryTabs.count
        XCTAssertGreaterThan(tabCount, 1, "真实源应返回多个分类")
        let secondTab = categoryTabs.element(boundBy: 1)
        let secondCategoryName = secondTab.label
        logger.log("switching to category tab[1]=\(secondCategoryName) (total \(tabCount))")
        secondTab.click()
        let heading = app.staticTexts["listHeading"]
        waitForLabel(heading, contains: secondCategoryName, timeout: 20)
        waitForVideoCards(app, timeout: 30, logger: logger)
        capture(app, "real-02-category-switched", logger: logger)

        // 3. Live search with debounce: typing alone triggers the search.
        let searchField = app.textFields["searchField"]
        waitFor(searchField, timeout: 10, "未找到搜索输入框", app: app)
        typeTextReliably(app, field: searchField, text: "2026", logger: logger)
        waitForLabel(heading, contains: "搜索“2026”", timeout: 25)
        waitForVideoCards(app, timeout: 30, logger: logger)
        logger.log("debounced search fired without submit click")
        capture(app, "real-03-search-results", logger: logger)

        // 4. Open multi-episode / multi-line result 夏季 2026.
        let summerCard = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "video-card-", "夏季 2026")
        ).firstMatch
        waitFor(summerCard, timeout: 20, "搜索结果中未找到 夏季 2026", app: app)
        logger.log("opening detail for \(summerCard.label)")
        clickWhenReady(summerCard, app: app, logger: logger, description: "夏季 2026 card")

        let detailTitle = app.staticTexts["detailTitle"]
        waitFor(detailTitle, timeout: 25, "真实源详情未加载", app: app)
        waitForLabel(detailTitle, contains: "夏季 2026", timeout: 15)
        let source0 = app.buttons["source-0"]
        let source1 = app.buttons["source-1"]
        waitFor(source0, timeout: 15, "未找到线路 1", app: app)
        waitFor(source1, timeout: 15, "未找到线路 2", app: app)
        let line1Episodes = elements(prefix: "episode-0-", app: app)
        waitFor(line1Episodes.firstMatch, timeout: 15, "线路 1 未解析出选集", app: app)
        let line1Count = line1Episodes.count
        XCTAssertGreaterThanOrEqual(line1Count, 4, "夏季 2026 线路 1 应至少有 4 集")
        let line2FirstLabel = elementText(app.buttons["episode-0-0"])
        logger.log("detail parsed: 夏季 2026, line1 episodes=\(line1Count), line1 first=\(line2FirstLabel)")

        // Switch to the iframe source line in detail and verify its episodes are
        // parsed and honestly labelled unsupported.
        clickWhenReady(source1, app: app, logger: logger, description: "source line 2")
        let line2Episodes = elements(prefix: "episode-1-", app: app)
        waitFor(line2Episodes.firstMatch, timeout: 15, "线路 2 未解析出选集", app: app)
        let line2Count = line2Episodes.count
        XCTAssertGreaterThanOrEqual(line2Count, 4, "夏季 2026 线路 2 应至少有 4 集")
        let line2EpisodeLabel = elementText(line2Episodes.firstMatch)
        XCTAssertTrue(line2EpisodeLabel.contains("不支持"), "iframe 线路应明确标记不支持，实际：\(line2EpisodeLabel)")
        logger.log("line2 iframe episodes=\(line2Count), first=\(line2EpisodeLabel)")
        capture(app, "real-04-detail-iframe-line", logger: logger)

        clickWhenReady(source0, app: app, logger: logger, description: "source line 1")
        waitFor(line1Episodes.firstMatch, timeout: 15, "切回线路 1 后未解析出选集", app: app)
        capture(app, "real-04-detail", logger: logger)

        // 5. Play episode 1 on line 1 (real HLS).
        clickWhenReady(line1Episodes.firstMatch, app: app, logger: logger, description: "line1 episode 1")
        waitForLabel(app.staticTexts["playerTitle"], contains: "夏季 2026", timeout: 20)
        waitPlayerEpisode(app, contains: "第1集")
        let badge = app.staticTexts["playerFormatBadge"]
        waitFor(badge, timeout: 10, "播放格式徽标未出现", app: app)
        XCTAssertEqual(elementText(badge), "M3U8")
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 35)
        waitForPlaybackAdvance(app, minimumElapsed: 1.0, timeout: 35, logger: logger)
        logger.log("episode 1 playing, progress=\(elementText(app.staticTexts["playbackProgress"]))")
        capture(app, "real-05-playing-ep1", logger: logger)

        // 6. Playback speed selection.
        chooseSpeed("1.5x", app: app, logger: logger)
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 12)
        let speedProgress = progressSeconds(app)
        _ = waitForProgress(
            app,
            timeout: 12,
            description: "playback continues at 1.5x",
            logger: logger,
            predicate: { $0 > speedProgress + 0.8 }
        )
        capture(app, "real-06-speed-1.5x", logger: logger)

        // 7. Pause via spacebar, seek with keyboard and buttons, resume via spacebar.
        pressKey(app, .space, marker: app.staticTexts["playbackProgress"], "space (pause)", logger: logger)
        waitForLabel(app.staticTexts["playbackStatus"], contains: "已暂停", timeout: 10)

        let t0 = progressSeconds(app)
        pressKey(app, .rightArrow, marker: app.staticTexts["playbackProgress"], "right arrow (+10s)", logger: logger)
        let t1 = waitForProgress(app, timeout: 12, description: "right arrow +10s", logger: logger, predicate: { $0 >= t0 + 8 })
        pressKey(app, .leftArrow, marker: app.staticTexts["playbackProgress"], "left arrow (-10s)", logger: logger)
        let t2 = waitForProgress(app, timeout: 12, description: "left arrow -10s", logger: logger, predicate: { $0 <= t1 - 8 })

        let forward = any(app, "forwardButton")
        waitFor(forward, timeout: 8, "未找到快进按钮", app: app)
        ensureForeground(app, marker: forward)
        forward.click()
        let t3 = waitForProgress(app, timeout: 12, description: "forward button +10s", logger: logger, predicate: { $0 >= t2 + 8 })

        let rewind = any(app, "rewindButton")
        waitFor(rewind, timeout: 8, "未找到快退按钮", app: app)
        ensureForeground(app, marker: rewind)
        rewind.click()
        _ = waitForProgress(app, timeout: 12, description: "rewind button -10s", logger: logger, predicate: { $0 <= t3 - 8 })
        capture(app, "real-07-paused-seeked", logger: logger)

        pressKey(app, .space, marker: app.staticTexts["playbackProgress"], "space (resume)", logger: logger)
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 15)
        waitForPlaybackAdvance(app, minimumElapsed: 1.0, timeout: 20, logger: logger)

        // 8. Next / previous episode via buttons and [ ] shortcuts.
        let nextButton = any(app, "nextEpisodeButton")
        waitFor(nextButton, timeout: 8, "未找到下一集按钮", app: app)
        ensureForeground(app, marker: nextButton)
        nextButton.click()
        waitPlayerEpisode(app, contains: "第2集")
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 35)
        waitForPlaybackAdvance(app, minimumElapsed: 1.0, timeout: 35, logger: logger)
        logger.log("next episode button switched to 第2集")
        capture(app, "real-08-next-episode-2", logger: logger)

        let prevButton = any(app, "previousEpisodeButton")
        waitFor(prevButton, timeout: 8, "未找到上一集按钮", app: app)
        ensureForeground(app, marker: prevButton)
        prevButton.click()
        waitPlayerEpisode(app, contains: "第1集")
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 35)
        waitForPlaybackAdvance(app, minimumElapsed: 1.0, timeout: 35, logger: logger)
        logger.log("previous episode button switched back to 第1集")

        pressCharKey(app, "]", marker: app.staticTexts["playerEpisodeLabel"], "] (next episode)", logger: logger)
        waitPlayerEpisode(app, contains: "第2集")
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 35)
        pressCharKey(app, "[", marker: app.staticTexts["playerEpisodeLabel"], "[ (previous episode)", logger: logger)
        waitPlayerEpisode(app, contains: "第1集")
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 35)
        logger.log("bracket shortcuts switched next/previous episode")

        // 9. Volume shortcuts.
        let volumeSlider = any(app, "volumeSlider")
        waitFor(volumeSlider, timeout: 8, "未找到音量滑块", app: app)
        let volumeBefore = "\(volumeSlider.value ?? "")"
        pressKey(app, .downArrow, marker: app.staticTexts["playbackStatus"], "down arrow (volume -10%)", logger: logger)
        pressKey(app, .downArrow, marker: app.staticTexts["playbackStatus"], "down arrow (volume -10%)", logger: logger)
        Thread.sleep(forTimeInterval: 0.6)
        let volumeAfter = "\(volumeSlider.value ?? "")"
        XCTAssertNotEqual(volumeBefore, volumeAfter, "音量快捷键未改变音量滑块")
        logger.log("volume changed via shortcuts: \(volumeBefore) -> \(volumeAfter)")

        // 10. Fullscreen via button and F shortcut.
        let fullscreen = any(app, "fullscreenButton")
        waitFor(fullscreen, timeout: 8, "未找到全屏按钮", app: app)
        ensureForeground(app, marker: fullscreen)
        fullscreen.click()
        waitForLabel(fullscreen, contains: "退出全屏", timeout: 10)
        logger.log("entered fullscreen via button")
        Thread.sleep(forTimeInterval: 1.0)
        capture(app, "real-09-fullscreen", logger: logger)
        pressCharKey(app, "f", marker: fullscreen, "f (exit fullscreen)", logger: logger)
        waitForLabel(fullscreen, contains: "全屏", timeout: 10)
        let fullscreenTitle = elementText(fullscreen)
        XCTAssertFalse(fullscreenTitle.contains("退出全屏"))
        logger.log("exited fullscreen via F shortcut: \(fullscreenTitle)")

        // 11. Unsupported iframe line shows a clear, recoverable error; switching back recovers.
        let line2 = app.buttons["playerSource-1"]
        waitFor(line2, timeout: 10, "未找到播放页线路切换按钮", app: app)
        ensureForeground(app, marker: line2)
        line2.click()
        let iframeError = waitForText(app, contains: "网页/iframe 播放页", timeout: 15)
        logger.log("unsupported line error shown: \(iframeError)")
        XCTAssertTrue(hasText(app, contains: "不支持"), "iframe 线路应明确标记不支持")
        XCTAssertFalse(app.buttons["playerRetryButton"].exists, "不支持的线路不应提供无效重试")
        capture(app, "real-10-iframe-unsupported", logger: logger)

        let line1 = app.buttons["playerSource-0"]
        waitFor(line1, timeout: 10, "未找到直链线路切换按钮", app: app)
        ensureForeground(app, marker: line1)
        line1.click()
        waitPlayerEpisode(app, contains: "第1集")
        waitForLabel(app.staticTexts["playbackStatus"], contains: "正在播放", timeout: 35)
        waitForPlaybackAdvance(app, minimumElapsed: 1.0, timeout: 35, logger: logger)
        logger.log("recovered by switching back to line 1, progress=\(elementText(app.staticTexts["playbackProgress"]))")
        capture(app, "real-11-recovered-playing", logger: logger)

        // 12. Esc shortcut returns to detail.
        pressKey(app, .escape, marker: app.staticTexts["playerTitle"], "escape (back to detail)", logger: logger)
        waitFor(any(app, "detailView"), timeout: 12, "Esc 未返回详情", app: app)
        waitForLabel(app.staticTexts["detailTitle"], contains: "夏季 2026", timeout: 10)
        logger.log("Esc returned to detail")
        capture(app, "real-12-back-to-detail", logger: logger)

        attachEvidenceFile(logger.fileURL, name: "real-source-core-playback.log")
    }

    // MARK: - 饭太硬 config auto-load + honest blocker for 玩偶哥哥┃4K弹幕

    func testFantaiyingAutoLoadsAndShowsWanOuGegeBlocker() throws {
        let logger = TestLogger(name: "fantaiying-wanou-blocker")
        let stateDir = makeStateDir(prefix: "MacBoxFantaiying")
        let app = launchMacBox(
            stateDir: stateDir,
            extraEnvironment: ["MACBOX_AUTO_CONFIG_URLS": "http://www.饭太硬.cc/tv"]
        )

        // Config is fetched through the app's own HTTP client and decoded from
        // the JPEG/base64 wrapper; all 49 sites are type=3 spiders.
        let summary = waitForText(app, contains: "49 不支持", timeout: 40)
        logger.log("饭太硬 auto-loaded summary: \(summary)")
        XCTAssertTrue(summary.contains("0 协议兼容"), "饭太硬 49 个站点均为 type=3，应显示 0 协议兼容：\(summary)")
        XCTAssertFalse(app.buttons["onboardingImportButton"].exists, "远程配置自动加载后不应显示导入引导")
        let wanouRow = app.buttons["site-row-玩偶"]
        waitFor(wanouRow, timeout: 15, "侧栏未出现 玩偶 site row", app: app)
        let rowLabel = elementText(wanouRow)
        logger.log("玩偶 site row label: \(rowLabel)")
        XCTAssertTrue(rowLabel.contains("玩偶哥哥"), "玩偶 row 应包含玩偶哥哥名称：\(rowLabel)")
        XCTAssertTrue(rowLabel.contains("不支持") && rowLabel.contains("csp_"), "玩偶 row 应标记 csp_ 爬虫不支持：\(rowLabel)")
        capture(app, "fantai-01-auto-loaded-49-sites", logger: logger)

        // Opening 玩偶哥哥┃4K弹幕 must show the honest unsupported explanation,
        // not a fake search box or fabricated playback.
        ensureForeground(app, marker: wanouRow)
        wanouRow.click()
        let unsupportedTitle = waitForText(app, contains: "此站点暂不支持", timeout: 15)
        let reasonText = waitForText(app, contains: "csp_WoGGGuard", timeout: 15)
        logger.log("玩偶哥哥 blocker title: \(unsupportedTitle); reason includes: \(reasonText)")
        XCTAssertFalse(app.textFields["searchField"].exists, "不支持的 csp 站点不应显示可用的搜索框")
        XCTAssertTrue(hasText(app, contains: "玩偶哥哥"), "不支持页面应展示站点信息")
        capture(app, "fantai-02-wanou-4k-blocked", logger: logger)
        attachEvidenceFile(logger.fileURL, name: "fantaiying-wanou-blocker.log")
    }

    private func hasText(_ app: XCUIApplication, contains text: String) -> Bool {
        app.staticTexts.allElementsBoundByIndex.contains { elementText($0).contains(text) }
    }
}
