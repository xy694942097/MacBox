import XCTest
@testable import MacBoxCore

final class CMSRequestBuilderTests: XCTestCase {
    private let base = URL(string: "https://cms.example.com/api.php/provide/vod/")!

    func testCategoriesURL() throws {
        let url = try CMSRequestBuilder.categoriesURL(baseURL: base)
        XCTAssertEqual(url.absoluteString, "https://cms.example.com/api.php/provide/vod/?ac=list")
    }

    func testVideosURLWithCategoryAndPage() throws {
        let url = try CMSRequestBuilder.videosURL(baseURL: base, categoryId: "2", page: 3)
        XCTAssertEqual(url.absoluteString, "https://cms.example.com/api.php/provide/vod/?ac=videolist&t=2&pg=3")
    }

    func testVideosURLWithoutCategoryAndClampsPage() throws {
        let url = try CMSRequestBuilder.videosURL(baseURL: base, categoryId: nil, page: 0)
        XCTAssertEqual(url.absoluteString, "https://cms.example.com/api.php/provide/vod/?ac=videolist&pg=1")
        let blank = try CMSRequestBuilder.videosURL(baseURL: base, categoryId: "  ", page: 1)
        XCTAssertEqual(blank.absoluteString, "https://cms.example.com/api.php/provide/vod/?ac=videolist&pg=1")
    }

    func testSearchURLPercentEncodesChineseKeyword() throws {
        let url = try CMSRequestBuilder.searchURL(baseURL: base, keyword: " 星海 ", page: 1)
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        let items = components.queryItems ?? []
        XCTAssertEqual(items.first(where: { $0.name == "ac" })?.value, "videolist")
        XCTAssertEqual(items.first(where: { $0.name == "wd" })?.value, "星海")
        XCTAssertEqual(items.first(where: { $0.name == "pg" })?.value, "1")
        XCTAssertTrue(url.absoluteString.contains("wd=%E6%98%9F%E6%B5%B7"))
    }

    func testDetailAndLegacyDetailURLs() throws {
        let detail = try CMSRequestBuilder.detailURL(baseURL: base, videoId: "101")
        XCTAssertEqual(detail.absoluteString, "https://cms.example.com/api.php/provide/vod/?ac=detail&ids=101")
        let legacy = try CMSRequestBuilder.legacyDetailURL(baseURL: base, videoId: "101")
        XCTAssertEqual(legacy.absoluteString, "https://cms.example.com/api.php/provide/vod/?ac=videolist&ids=101")
    }

    func testPreservesExtraProviderParametersAndReplacesManagedOnes() throws {
        let baseWithQuery = URL(string: "https://cms.example.com/api.php/provide/vod/?ac=list&at=json&token=abc&t=9&pg=7")!
        let url = try CMSRequestBuilder.videosURL(baseURL: baseWithQuery, categoryId: "1", page: 2)
        let components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        let items = components.queryItems ?? []
        XCTAssertEqual(items.filter { $0.name == "ac" }.count, 1)
        XCTAssertEqual(items.filter { $0.name == "t" }.count, 1)
        XCTAssertEqual(items.filter { $0.name == "pg" }.count, 1)
        XCTAssertEqual(items.first(where: { $0.name == "ac" })?.value, "videolist")
        XCTAssertEqual(items.first(where: { $0.name == "t" })?.value, "1")
        XCTAssertEqual(items.first(where: { $0.name == "pg" })?.value, "2")
        XCTAssertEqual(items.first(where: { $0.name == "at" })?.value, "json")
        XCTAssertEqual(items.first(where: { $0.name == "token" })?.value, "abc")
    }

    func testInvalidInputs() {
        XCTAssertThrowsError(try CMSRequestBuilder.searchURL(baseURL: base, keyword: "  ", page: 1)) { error in
            XCTAssertEqual(error as? CMSURLBuilderError, .emptyKeyword)
        }
        XCTAssertThrowsError(try CMSRequestBuilder.detailURL(baseURL: base, videoId: " ")) { error in
            XCTAssertEqual(error as? CMSURLBuilderError, .emptyVideoID)
        }
        XCTAssertThrowsError(try CMSRequestBuilder.legacyDetailURL(baseURL: base, videoId: "")) { error in
            XCTAssertEqual(error as? CMSURLBuilderError, .emptyVideoID)
        }
        XCTAssertThrowsError(try CMSRequestBuilder.categoriesURL(baseURL: URL(string: "ftp://example.com/api")!)) { error in
            guard case .invalidBaseURL = error as? CMSURLBuilderError else {
                return XCTFail("Expected invalidBaseURL, got \(error)")
            }
        }
    }
}
