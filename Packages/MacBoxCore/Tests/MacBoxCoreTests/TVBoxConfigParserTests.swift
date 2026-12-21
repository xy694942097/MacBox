import XCTest
@testable import MacBoxCore

final class TVBoxConfigParserTests: XCTestCase {
    func testParsesCommonTVBoxConfigWithVariants() throws {
        let json = """
        {
          "name": "测试配置",
          "author": "MacBox Tests",
          "parses": [{"name": "parse", "type": 1, "url": "https://example.com/jar"}],
          "sites": [
            {
              "key": "cms_a",
              "name": "标准 JSON 站",
              "type": 1,
              "api": "https://cms.example.com/api.php/provide/vod/",
              "searchable": 1,
              "quickSearch": 1,
              "filterable": 1
            },
            {
              "key": "cms_b",
              "name": "字符串类型 JSON 站",
              "type": "1",
              "api": "http://cms2.example.com/api.php/provide/vod/?ac=list&at=json",
              "searchable": "0"
            },
            {
              "key": "csp_1",
              "name": "CSP 爬虫",
              "type": 3,
              "api": "csp_Demo"
            },
            {
              "key": "jar_site",
              "name": "JAR 站",
              "type": 3,
              "api": "https://example.com/spider.jar"
            },
            {
              "key": "py_site",
              "name": "Python 站",
              "type": 3,
              "api": "https://example.com/spider.py"
            },
            {
              "key": "xml_site",
              "name": "XML 站",
              "type": 0,
              "api": "https://example.com/api.php/provide/vod/at/xml/"
            },
            {
              "key": "remote_site",
              "name": "远程爬虫",
              "type": 4,
              "api": "https://example.com/spider"
            },
            {
              "key": "no_type",
              "name": "未声明类型",
              "api": "https://example.com/api.php/provide/vod/"
            },
            {
              "key": "no_api",
              "name": "缺少 API",
              "type": 1
            },
            {
              "key": "bad_api",
              "name": "非 HTTP",
              "type": 1,
              "api": "ftp://example.com/api.php"
            }
          ]
        }
        """
        let config = try TVBoxConfigParser.parse(jsonString: json)
        XCTAssertEqual(config.name, "测试配置")
        XCTAssertEqual(config.author, "MacBox Tests")
        XCTAssertEqual(config.parseCount, 1)
        XCTAssertEqual(config.sites.count, 10)
        XCTAssertTrue(config.warnings.isEmpty)

        let cmsA = config.sites[0]
        XCTAssertEqual(cmsA.name, "标准 JSON 站")
        XCTAssertEqual(cmsA.type, "1")
        XCTAssertTrue(cmsA.searchable)
        XCTAssertTrue(cmsA.quickSearch)
        XCTAssertTrue(cmsA.filterable)
        XCTAssertEqual(cmsA.compatibility, .appleCMSJSON(baseURL: URL(string: "https://cms.example.com/api.php/provide/vod/")!))

        let cmsB = config.sites[1]
        XCTAssertEqual(cmsB.type, "1")
        XCTAssertFalse(cmsB.searchable)
        XCTAssertEqual(
            cmsB.compatibility,
            .appleCMSJSON(baseURL: URL(string: "http://cms2.example.com/api.php/provide/vod/?ac=list&at=json")!)
        )

        XCTAssertEqual(config.sites[2].compatibility.unsupportedReason?.kind, .cspSpider)
        XCTAssertEqual(config.sites[3].compatibility.unsupportedReason?.kind, .jarDexSpider)
        XCTAssertEqual(config.sites[4].compatibility.unsupportedReason?.kind, .pythonSpider)
        XCTAssertEqual(config.sites[5].compatibility.unsupportedReason?.kind, .xmlCMS)
        XCTAssertEqual(config.sites[6].compatibility.unsupportedReason?.kind, .remoteSpider)
        XCTAssertEqual(config.sites[7].compatibility.unsupportedReason?.kind, .unknownType)
        XCTAssertEqual(config.sites[8].compatibility.unsupportedReason?.kind, .missingAPI)
        XCTAssertEqual(config.sites[9].compatibility.unsupportedReason?.kind, .invalidAPI)

        XCTAssertTrue(config.sites[2].compatibility.unsupportedReason!.message.contains("csp_"))
        XCTAssertEqual(config.supportedSites.count, 2)
        XCTAssertEqual(config.unsupportedSites.count, 8)
        XCTAssertEqual(cmsA.compatibility.badgeText, "CMS JSON")
        XCTAssertEqual(config.sites[2].compatibility.badgeText, "不支持")
    }

    func testClassificationIsConservativeForSpidersAndJarFields() throws {
        let json = """
        {
          "sites": [
            {"key": "csp_misleading", "name": "伪装类型", "type": 1, "api": "csp_Real"},
            {"key": "plain", "name": "带 Jar 的站点", "type": 1, "api": "https://example.com/api.php/provide/vod/", "jar": "https://example.com/a.jar"},
            {"key": "dex", "name": "DEX", "type": 3, "api": "https://example.com/a.dex?x=1"},
            {"key": "py_key", "name": "py 前缀", "type": 3, "api": "http://example.com/x"},
            {"key": "pytype", "name": "python 类型", "type": "python", "api": "http://example.com/x"},
            {"key": "type2", "name": "type 2", "type": 2, "api": "https://example.com/x"},
            {"key": "weird", "name": "未知类型", "type": 9, "api": "https://example.com/x"},
            {"key": "alias", "name": "JSON 别名", "type": "JSON", "api": "https://example.com/api.php/provide/vod/"},
            {"key": "nonzero", "name": "但 key 是 csp", "type": 3, "api": "https://example.com/api.php/provide/vod/"}
          ]
        }
        """
        let config = try TVBoxConfigParser.parse(jsonString: json)
        XCTAssertEqual(config.sites[0].compatibility.unsupportedReason?.kind, .cspSpider)
        XCTAssertEqual(config.sites[1].compatibility.unsupportedReason?.kind, .jarDexSpider)
        XCTAssertEqual(config.sites[2].compatibility.unsupportedReason?.kind, .jarDexSpider)
        XCTAssertEqual(config.sites[3].compatibility.unsupportedReason?.kind, .pythonSpider)
        XCTAssertEqual(config.sites[4].compatibility.unsupportedReason?.kind, .pythonSpider)
        XCTAssertEqual(config.sites[5].compatibility.unsupportedReason?.kind, .remoteSpider)
        XCTAssertEqual(config.sites[6].compatibility.unsupportedReason?.kind, .unknownType)
        XCTAssertTrue(config.sites[7].compatibility.isSupported)
        // type=3 with a plain CMS-looking URL must still be treated as a spider.
        XCTAssertEqual(config.sites[8].compatibility.unsupportedReason?.kind, .cspSpider)
    }

    func testAcceptsUTF8BOMAndSkipsNonObjectEntriesWithWarning() throws {
        let json = "\u{FEFF}{\"sites\":[{\"key\":\"a\",\"name\":\"A\",\"type\":1,\"api\":\"https://example.com/api\"},\"oops\",42]}"
        let config = try TVBoxConfigParser.parse(jsonString: json)
        XCTAssertEqual(config.sites.count, 1)
        XCTAssertEqual(config.warnings.count, 2)
        XCTAssertTrue(config.sites[0].compatibility.isSupported)
    }

    func testParsesFromDataUTF8AndUTF16() throws {
        let json = "{\"sites\":[{\"key\":\"a\",\"name\":\"A\",\"type\":1,\"api\":\"https://example.com/api\"}]}"
        let utf8 = try TVBoxConfigParser.parse(data: Data(json.utf8))
        XCTAssertEqual(utf8.sites.count, 1)
        let utf16Data = try XCTUnwrap(json.data(using: .utf16))
        let utf16 = try TVBoxConfigParser.parse(data: utf16Data)
        XCTAssertEqual(utf16.sites.count, 1)
    }

    func testEmptySitesArrayIsValid() throws {
        let config = try TVBoxConfigParser.parse(jsonString: "{\"sites\":[]}")
        XCTAssertTrue(config.sites.isEmpty)
        XCTAssertNil(config.name)
    }

    func testErrorInputs() {
        XCTAssertThrowsError(try TVBoxConfigParser.parse(jsonString: "")) { error in
            XCTAssertEqual(error as? TVBoxConfigError, .emptyContent)
        }
        XCTAssertThrowsError(try TVBoxConfigParser.parse(jsonString: "   \n")) { error in
            XCTAssertEqual(error as? TVBoxConfigError, .emptyContent)
        }
        XCTAssertThrowsError(try TVBoxConfigParser.parse(jsonString: "{not json")) { error in
            guard case .invalidJSON = error as? TVBoxConfigError else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
        }
        XCTAssertThrowsError(try TVBoxConfigParser.parse(jsonString: "[]")) { error in
            XCTAssertEqual(error as? TVBoxConfigError, .invalidRoot)
        }
        XCTAssertThrowsError(try TVBoxConfigParser.parse(jsonString: "{\"sites\":{}}")) { error in
            XCTAssertEqual(error as? TVBoxConfigError, .invalidSites)
        }
        XCTAssertThrowsError(try TVBoxConfigParser.parse(jsonString: "{\"name\":\"x\"}")) { error in
            XCTAssertEqual(error as? TVBoxConfigError, .missingSites)
        }
    }
}
