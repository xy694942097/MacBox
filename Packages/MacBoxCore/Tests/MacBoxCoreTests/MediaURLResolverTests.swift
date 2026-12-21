import XCTest
@testable import MacBoxCore

final class MediaURLResolverTests: XCTestCase {
    func testClassifiesSupportedFormats() {
        XCTAssertEqual(MediaURLResolver.classify("https://media.example.com/a.mp4"), .mp4)
        XCTAssertEqual(MediaURLResolver.classify("https://media.example.com/a.MP4?token=1#t=2"), .mp4)
        XCTAssertEqual(MediaURLResolver.classify("http://127.0.0.1:8080/video.m3u8?sign=abc"), .m3u8)
        XCTAssertEqual(MediaURLResolver.classify("https://media.example.com/a.mov"), .mp4)
        XCTAssertEqual(MediaURLResolver.classify("https://media.example.com/stream?id=1"), .httpOther)
        XCTAssertTrue(MediaURLResolver.classify("https://media.example.com/a.mp4").isPlayable)
        XCTAssertEqual(MediaURLResolver.classify("https://media.example.com/a.m3u8").badgeText, "M3U8")
    }

    func testRejectsUnsupportedFormatsAndProtocolsWithReasons() {
        let flv = MediaURLResolver.classify("https://media.example.com/a.flv")
        guard case .unsupported(let flvReason) = flv else { return XCTFail("Expected unsupported") }
        XCTAssertTrue(flvReason.contains(".flv"))
        XCTAssertFalse(flv.isPlayable)

        let mkvs = MediaURLResolver.classify("https://media.example.com/a.mkv")
        XCTAssertFalse(mkvs.isPlayable)

        let iframePage = MediaURLResolver.classify("https://www.tpvod.com/player.html?uri=https%3A%2F%2Fexample.com%2Fa.m3u8")
        guard case .unsupported(let iframeReason) = iframePage else { return XCTFail("Expected unsupported iframe page") }
        XCTAssertTrue(iframeReason.contains("iframe"))
        XCTAssertFalse(iframePage.isPlayable)

        let magnet = MediaURLResolver.classify("magnet:?xt=urn:btih:abc")
        guard case .unsupported(let magnetReason) = magnet else { return XCTFail("Expected unsupported") }
        XCTAssertTrue(magnetReason.contains("magnet"))

        let ftp = MediaURLResolver.classify("ftp://media.example.com/a.mp4")
        guard case .unsupported(let ftpReason) = ftp else { return XCTFail("Expected unsupported") }
        XCTAssertTrue(ftpReason.contains("ftp"))

        let empty = MediaURLResolver.classify("   ")
        XCTAssertEqual(empty, .unsupported(reason: "缺少播放地址"))
        let invalid = MediaURLResolver.classify("not a url")
        XCTAssertEqual(invalid, .unsupported(reason: "播放地址不是有效的 URL"))
    }

    func testResolveReturnsURLForPlayableFormats() throws {
        let ok = try MediaURLResolver.resolve(" https://media.example.com/a.mp4 ").get()
        XCTAssertEqual(ok.url.absoluteString, "https://media.example.com/a.mp4")
        XCTAssertEqual(ok.format, .mp4)

        let hls = try MediaURLResolver.resolve("https://media.example.com/live/index.m3u8").get()
        XCTAssertEqual(hls.format, .m3u8)

        XCTAssertThrowsError(try MediaURLResolver.resolve("https://media.example.com/a.flv").get()) { error in
            let message = (error as? MediaResolveError)?.errorDescription ?? ""
            XCTAssertTrue(message.contains(".flv"))
        }
    }
}
