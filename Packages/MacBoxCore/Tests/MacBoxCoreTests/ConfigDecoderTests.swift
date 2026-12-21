import XCTest
@testable import MacBoxCore

final class ConfigDecoderTests: XCTestCase {
    func testDecodesFongMiStyleImageWrappedBase64ConfigWithComments() throws {
        let jsonc = """
        {
        // comment line inside config
        "spider": "https://example.com/a.jpg;md5;abc",
        "sites": [
        {"key": "玩偶", "name": "玩偶哥哥4K", "type": 3, "api": "csp_WoGGGuard"},
        //{"key": "removed", "name": "commented", "type": 1, "api": "https://x"}
        {"key": "ok", "name": "CMS", "type": 1, "api": "https://example.com/api.php/provide/vod/"}
        ]
        }
        """
        let payload = Data(jsonc.utf8).base64EncodedString()
        let marker = "alFoySJl**"
        // Simulate a JPEG image header + appended wrapper without base64-decodable noise.
        var bytes = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46])
        bytes.append(Data(marker.utf8))
        bytes.append(Data(payload.utf8))
        let text = try TVBoxConfigParser.decodeText(from: bytes)
        XCTAssertFalse(text.contains("// comment"))
        let config = try TVBoxConfigParser.parse(json: try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)))
        XCTAssertEqual(config.sites.count, 2)
        XCTAssertEqual(config.sites[0].name, "玩偶哥哥4K")
        XCTAssertEqual(config.sites[0].compatibility, .woggCloud(baseURL: URL(string: "https://www.wogg.net")!))
        XCTAssertEqual(config.sites[1].compatibility, .appleCMSJSON(baseURL: URL(string: "https://example.com/api.php/provide/vod/")!))
    }

    func testStripsCRLFCommentsAndKeepsURLsAndVariationSelectors() throws {
        let jsonc = "{\r\n  \"sites\": [\r\n"
            + "    {\"key\":\"xb\",\"name\":\"\u{FE0F}短视频(XB)\",\"type\":3,\"api\":\"csp_XBPQ\",\"ext\":\"分类url:http://www.sharenice.net/{cateId},嗅探词:play/?#?item\"},\r\n"
            + "    //{\"key\":\"commented\",\"name\":\"removed\",\"type\":3,\"api\":\"csp_X\"},\r\n"
            + "    {\"key\":\"cms\",\"name\":\"CMS\",\"type\":1,\"api\":\"https://example.com/api.php/provide/vod/\"}\r\n"
            + "  ]\r\n}"
        let decoded = try TVBoxConfigParser.decodeText(from: Data(jsonc.utf8))
        XCTAssertTrue(decoded.contains("http://www.sharenice.net/{cateId}"))
        XCTAssertFalse(decoded.contains("commented"))
        let config = try TVBoxConfigParser.parse(jsonString: decoded)
        XCTAssertEqual(config.sites.count, 2)
        XCTAssertEqual(config.sites[0].name, "\u{FE0F}短视频(XB)")
        XCTAssertEqual(config.sites[0].ext, "分类url:http://www.sharenice.net/{cateId},嗅探词:play/?#?item")
        XCTAssertTrue(config.sites[1].compatibility.isSupported)
    }

    func testCommentsInsideURLStringsSurvive() throws {
        let json = """
        {
        "sites": [
        {"key": "a", "name": "A", "type": 1, "api": "https://example.com/api.php/provide/vod/"}
        ]
        }
        """
        let config = try TVBoxConfigParser.parse(jsonString: json)
        XCTAssertEqual(config.sites.count, 1)
        XCTAssertEqual(config.sites[0].api, "https://example.com/api.php/provide/vod/")
    }
}
