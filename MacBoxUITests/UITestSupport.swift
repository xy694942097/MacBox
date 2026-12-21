import XCTest
import Foundation

let repoRootURL: URL = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent()
    .deletingLastPathComponent()

/// The XCUITest runner is sandboxed, so evidence is written to its temporary
/// directory and attached to the test result bundle. `scripts/run_ui_tests.sh`
/// exports attachments into `TestEvidence/`; all UI tests use live real
/// sources (no mock server).
let evidenceRootURL = FileManager.default.temporaryDirectory
    .appendingPathComponent("MacBoxUITestEvidence", isDirectory: true)
let screenshotsURL = evidenceRootURL.appendingPathComponent("screenshots", isDirectory: true)
let evidenceLogsURL = evidenceRootURL.appendingPathComponent("logs", isDirectory: true)

final class TestLogger {
    let fileURL: URL
    private let lock = NSLock()

    init(name: String) {
        try? FileManager.default.createDirectory(at: evidenceLogsURL, withIntermediateDirectories: true)
        fileURL = evidenceLogsURL.appendingPathComponent("\(name).log")
        try? "".write(to: fileURL, atomically: true, encoding: .utf8)
    }

    func log(_ message: String) {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let line = "[\(formatter.string(from: Date()))] \(message)\n"
        lock.lock()
        if let handle = try? FileHandle(forWritingTo: fileURL) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: Data(line.utf8))
        }
        lock.unlock()
        print(message)
    }
}

extension XCTestCase {
    /// Fixed test real-source config. The app auto-loads it on launch through
    /// `MACBOX_AUTO_CONFIG_PATH`; UI tests never open the import dialog.
    var defaultRealSourceConfigPath: String {
        repoRootURL.appendingPathComponent("MacBox/DefaultSources.json").path
    }

    func launchMacBox(stateDir: URL, extraEnvironment: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["MACBOX_STATE_DIR"] = stateDir.path
        if extraEnvironment["MACBOX_DISABLE_AUTO_DEFAULTS"] != "1",
           extraEnvironment["MACBOX_AUTO_CONFIG_URLS"] == nil {
            app.launchEnvironment["MACBOX_AUTO_CONFIG_PATH"] = defaultRealSourceConfigPath
        }
        for (key, value) in extraEnvironment {
            app.launchEnvironment[key] = value
        }
        app.launchArguments += ["-ApplePersistenceIgnoreState", "YES"]
        app.launch()
        XCTAssertTrue(app.windows.firstMatch.waitForExistence(timeout: 25), "MacBox window did not appear")
        app.activate()
        return app
    }

    func makeStateDir(prefix: String) -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("\(prefix)-\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    func capture(_ app: XCUIApplication, _ name: String, logger: TestLogger) {
        try? FileManager.default.createDirectory(at: screenshotsURL, withIntermediateDirectories: true)
        let window = app.windows.firstMatch
        let screenshot = window.exists ? window.screenshot() : XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = "\(name).png"
        attachment.lifetime = .keepAlways
        add(attachment)
        let target = screenshotsURL.appendingPathComponent("\(name).png")
        if (try? screenshot.pngRepresentation.write(to: target)) != nil {
            logger.log("screenshot: \(name)")
        } else {
            logger.log("screenshot: \(name) (attachment only)")
        }
    }

    func attachEvidenceFile(_ url: URL, name: String) {
        guard let data = try? Data(contentsOf: url) else { return }
        let attachment = XCTAttachment(data: data, uniformTypeIdentifier: "public.plain-text")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Re-activates MacBox when another app on the shared desktop stole focus
    /// during automation, waiting until `marker` is queryable again.
    @discardableResult
    func ensureForeground(_ app: XCUIApplication, marker: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if app.state == .runningForeground && marker.exists {
                return true
            }
            app.activate()
            Thread.sleep(forTimeInterval: 0.5)
        }
        return app.state == .runningForeground && marker.exists
    }

    func waitFor(_ element: XCUIElement, timeout: TimeInterval = 15, _ message: String = "", app: XCUIApplication? = nil, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        if !element.waitForExistence(timeout: timeout) {
            var detail = message.isEmpty ? "Timed out waiting for element: \(element)" : message
            if let app {
                detail += "\nHIERARCHY:\n\(app.debugDescription)"
            }
            XCTFail(detail, file: file, line: line)
        }
        return element
    }

    /// SwiftUI `Text` on macOS exposes its string in the accessibility `value`
    /// rather than `label`; buttons expose `label`. Read whichever is present.
    func elementText(_ element: XCUIElement) -> String {
        guard element.exists else { return "" }
        let value = (element.value as? String) ?? ""
        return value.isEmpty ? element.label : value
    }

    @discardableResult
    func waitForLabel(_ element: XCUIElement, contains text: String, timeout: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && elementText(element).contains(text) {
                return true
            }
            Thread.sleep(forTimeInterval: 0.2)
        }
        XCTFail("Timed out waiting for text of \(element) to contain '\(text)', actual='\(element.exists ? elementText(element) : "<missing>")'", file: file, line: line)
        return false
    }

    /// Polls all static texts for one containing the expected substring.
    @discardableResult
    func waitForText(_ app: XCUIApplication, contains text: String, timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) -> String {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for element in app.staticTexts.allElementsBoundByIndex {
                let value = elementText(element)
                if value.contains(text) {
                    return value
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        let sample = app.staticTexts.allElementsBoundByIndex.map { elementText($0) }.filter { !$0.isEmpty }.prefix(12).joined(separator: " | ")
        XCTFail("未找到包含“\(text)”的文本。当前可见文本：\(sample)", file: file, line: line)
        return ""
    }

    @discardableResult
    func waitForAnyText(_ app: XCUIApplication, containsAny texts: [String], timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) -> String {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for element in app.staticTexts.allElementsBoundByIndex {
                let value = elementText(element)
                if texts.contains(where: { value.contains($0) }) {
                    return value
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        let sample = app.staticTexts.allElementsBoundByIndex.map { elementText($0) }.filter { !$0.isEmpty }.prefix(12).joined(separator: " | ")
        XCTFail("未找到包含任意关键词 \(texts) 的文本。当前可见文本：\(sample)", file: file, line: line)
        return ""
    }

    func hasText(_ app: XCUIApplication, exact text: String) -> Bool {
        app.staticTexts.allElementsBoundByIndex.contains { elementText($0) == text }
    }

    @discardableResult
    func waitForPlaybackAdvance(_ app: XCUIApplication, minimumElapsed: Double = 1.0, timeout: TimeInterval = 25, logger: TestLogger, file: StaticString = #filePath, line: UInt = #line) -> Bool {
        let progress = app.staticTexts["playbackProgress"]
        let deadline = Date().addingTimeInterval(timeout)
        var lastLabel = ""
        while Date() < deadline {
            if progress.exists {
                lastLabel = elementText(progress)
                let elapsedPart = lastLabel.components(separatedBy: "/").first?.trimmingCharacters(in: .whitespaces) ?? ""
                let pieces = elapsedPart.split(separator: ":").compactMap { Double($0) }
                var seconds = 0.0
                for piece in pieces { seconds = seconds * 60 + piece }
                if seconds >= minimumElapsed {
                    logger.log("playback advanced: \(lastLabel)")
                    return true
                }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTFail("播放进度未前进，最后看到的进度：'\(lastLabel)'", file: file, line: line)
        return false
    }
}
