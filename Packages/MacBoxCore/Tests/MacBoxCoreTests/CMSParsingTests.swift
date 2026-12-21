import XCTest
@testable import MacBoxCore

final class CMSParsingTests: XCTestCase {
    // MARK: - Categories

    func testParsesStandardCategories() throws {
        let json = """
        {"code":1,"msg":"数据列表","page":1,"pagecount":2,"limit":"20","total":25,"class":[
          {"type_id":1,"type_name":"电影"},
          {"type_id":"2","type_name":"剧集"},
          {"type_id":3,"type_name":""},
          {"type_name":"无 ID 分类"}
        ],"list":[]}
        """
        let categories = try CMSResponseParser.parseCategories(from: Data(json.utf8))
        XCTAssertEqual(categories, [
            CMSCategory(id: "1", name: "电影"),
            CMSCategory(id: "2", name: "剧集"),
            CMSCategory(id: "3", name: "分类 3")
        ])
    }

    func testParsesVariantCategoryWrappers() throws {
        let wrapped = """
        {"code":"1","data":{"classes":[{"typeId":10,"typeName":"纪录"},{"id":"11","name":"动画"}]}}
        """
        let categories = try CMSResponseParser.parseCategories(from: Data(wrapped.utf8))
        XCTAssertEqual(categories, [CMSCategory(id: "10", name: "纪录"), CMSCategory(id: "11", name: "动画")])

        let plainDataArray = """
        {"code":1,"data":[{"tid":"7","title":"短片"},{"tid":"8","title":"短片"}]}
        """
        let categories2 = try CMSResponseParser.parseCategories(from: Data(plainDataArray.utf8))
        XCTAssertEqual(categories2, [CMSCategory(id: "7", name: "短片"), CMSCategory(id: "8", name: "短片")])
    }

    func testCategoriesMissingReturnsEmpty() throws {
        let json = #"{"code":1,"list":[]}"#
        let categories = try CMSResponseParser.parseCategories(from: Data(json.utf8))
        XCTAssertTrue(categories.isEmpty)
    }

    // MARK: - List

    func testParsesStandardListWithHTMLAndRelativePoster() throws {
        let json = """
        {
          "code": 1,
          "msg": "数据列表",
          "page": "2",
          "pagecount": "4",
          "limit": "10",
          "total": 35,
          "list": [
            {
              "vod_id": 101,
              "vod_name": "<font color=\\"red\\">星</font>海航线",
              "vod_pic": "/upload/poster/101.jpg",
              "vod_remarks": "更新至 第2集",
              "vod_year": "2026",
              "type_id": 1,
              "type_name": "电影 &amp; 科幻"
            },
            {
              "vod_id": "102",
              "vod_name": "山谷里的信号",
              "vod_pic": "//cdn.example.com/poster/102.jpg",
              "vod_remarks": "",
              "vod_year": 2025
            }
          ]
        }
        """
        let base = URL(string: "https://cms.example.com/api.php/provide/vod/")!
        let page = try CMSResponseParser.parseList(from: Data(json.utf8), baseURL: base)
        XCTAssertEqual(page.page, 2)
        XCTAssertEqual(page.pageCount, 4)
        XCTAssertEqual(page.total, 35)
        XCTAssertEqual(page.limit, 10)
        XCTAssertTrue(page.hasMore)
        XCTAssertEqual(page.items.count, 2)

        let first = page.items[0]
        XCTAssertEqual(first.id, "101")
        XCTAssertEqual(first.name, "星海航线")
        XCTAssertEqual(first.posterURL?.absoluteString, "https://cms.example.com/upload/poster/101.jpg")
        XCTAssertEqual(first.remarks, "更新至 第2集")
        XCTAssertEqual(first.year, "2026")
        XCTAssertEqual(first.categoryId, "1")
        XCTAssertEqual(first.typeName, "电影 & 科幻")

        let second = page.items[1]
        XCTAssertEqual(second.id, "102")
        XCTAssertEqual(second.posterURL?.absoluteString, "https://cdn.example.com/poster/102.jpg")
        XCTAssertNil(second.remarks)
        XCTAssertEqual(second.year, "2025")
    }

    func testParsesDataWrapperWithCamelCaseAliases() throws {
        let json = """
        {
          "code": 1,
          "data": {
            "page": "1",
            "pagecount": "2",
            "total": "3",
            "list": [
              {"id": "201", "title": "变体影片", "cover": "https://img.example.com/201.jpg", "note": "HD", "typeName": "剧情"},
              {"video_id": 202, "name": "另一部", "poster": "https://img.example.com/202.jpg"}
            ]
          }
        }
        """
        let page = try CMSResponseParser.parseList(from: Data(json.utf8))
        XCTAssertEqual(page.page, 1)
        XCTAssertEqual(page.pageCount, 2)
        XCTAssertEqual(page.total, 3)
        XCTAssertEqual(page.items.map(\.id), ["201", "202"])
        XCTAssertEqual(page.items[0].name, "变体影片")
        XCTAssertEqual(page.items[0].posterURL?.absoluteString, "https://img.example.com/201.jpg")
        XCTAssertEqual(page.items[0].remarks, "HD")
        XCTAssertEqual(page.items[0].typeName, "剧情")
    }

    func testParsesDataArrayAndResultList() throws {
        let dataArray = #"{"code":1,"data":[{"id":1,"title":"A"},{"id":2,"title":"B"}]}"#
        let page1 = try CMSResponseParser.parseList(from: Data(dataArray.utf8))
        XCTAssertEqual(page1.items.map(\.name), ["A", "B"])
        XCTAssertEqual(page1.page, 1)
        XCTAssertFalse(page1.hasMore)

        let resultWrapper = #"{"status":"ok","result":{"list":[{"vid":3,"name":"C"}],"page":1}}"#
        let page2 = try CMSResponseParser.parseList(from: Data(resultWrapper.utf8))
        XCTAssertEqual(page2.items.map(\.id), ["3"])
    }

    func testEmptyListIsValid() throws {
        let json = #"{"code":1,"page":1,"pagecount":0,"total":0,"list":[]}"#
        let page = try CMSResponseParser.parseList(from: Data(json.utf8))
        XCTAssertTrue(page.items.isEmpty)
        XCTAssertEqual(page.page, 1)
        XCTAssertEqual(page.pageCount, 1)
        XCTAssertFalse(page.hasMore)
    }

    func testPageCountDerivedFromTotalAndLimit() throws {
        let json = #"{"code":1,"page":"2","limit":"4","total":"10","list":[{"vod_id":1,"vod_name":"A"}]}"#
        let page = try CMSResponseParser.parseList(from: Data(json.utf8))
        XCTAssertEqual(page.pageCount, 3)
        XCTAssertTrue(page.hasMore)
    }

    func testAcceptsJSONPWrapper() throws {
        let jsonp = #"cb({"code":1,"list":[{"vod_id":9,"vod_name":"JSONP 影片"}]});"#
        let page = try CMSResponseParser.parseList(from: Data(jsonp.utf8))
        XCTAssertEqual(page.items.first?.name, "JSONP 影片")
    }

    func testListErrorInputs() {
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("{\"code\":0,\"msg\":\"参数错误\"}".utf8))) { error in
            XCTAssertEqual(error as? CMSError, .apiError("参数错误"))
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("<!DOCTYPE html><html><body>blocked</body></html>".utf8))) { error in
            guard case .invalidJSON(let detail) = error as? CMSError else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
            XCTAssertTrue(detail.contains("HTML"))
        }
        // FongMi-compatible behavior for real CMS nodes that answer
        // unsupported actions with a short plain-text message.
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("not json at all".utf8))) { error in
            XCTAssertEqual(error as? CMSError, .apiError("接口返回：not json at all"))
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("[]".utf8))) { error in
            guard case .invalidJSON = error as? CMSError else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("{broken".utf8))) { error in
            guard case .invalidJSON = error as? CMSError else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("{\"code\":1,\"list\":\"nope\"}".utf8))) { error in
            guard case .invalidResponse = error as? CMSError else {
                return XCTFail("Expected invalidResponse, got \(error)")
            }
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("{\"code\":1,\"msg\":\"ok\"}".utf8))) { error in
            guard case .invalidResponse = error as? CMSError else {
                return XCTFail("Expected invalidResponse, got \(error)")
            }
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data("{\"code\":1,\"list\":[{\"foo\":\"bar\"}]}".utf8))) { error in
            guard case .invalidResponse = error as? CMSError else {
                return XCTFail("Expected invalidResponse, got \(error)")
            }
        }
        XCTAssertThrowsError(try CMSResponseParser.parseList(from: Data())) { error in
            guard case .invalidJSON = error as? CMSError else {
                return XCTFail("Expected invalidJSON, got \(error)")
            }
        }
    }

    // MARK: - Play URLs

    func testParsesMultiplePlaySourcesAndEpisodeURLs() {
        let playFrom = "高清 M3U8$$$本地 MP4$$$有问题"
        let playURL = "第1集$https://cdn.example.com/a/index.m3u8#第2集$https://cdn.example.com/a/2.m3u8?token=x$$$第1集$https://cdn.example.com/a/1.mp4#第2集$ https://cdn.example.com/a/2.mp4 #只看标题$$$坏格式$magnet:?xt=urn:btih:abc#空地址$"
        let sources = CMSResponseParser.parsePlaySources(playFrom: playFrom, playURL: playURL)
        XCTAssertEqual(sources.count, 3)
        XCTAssertEqual(sources[0].name, "高清 M3U8")
        XCTAssertEqual(sources[0].episodes.map(\.title), ["第1集", "第2集"])
        XCTAssertEqual(sources[0].episodes[1].rawURL, "https://cdn.example.com/a/2.m3u8?token=x")
        XCTAssertEqual(sources[0].episodes[0].mediaFormat, .m3u8)
        XCTAssertEqual(sources[1].episodes[0].mediaFormat, .mp4)
        XCTAssertEqual(sources[1].episodes[1].rawURL, "https://cdn.example.com/a/2.mp4")
        XCTAssertEqual(sources[2].episodes[0].mediaFormat, .unsupported(reason: "不支持的播放协议：magnet"))
        XCTAssertEqual(sources[2].episodes[1].rawURL, "")
        XCTAssertEqual(sources[2].episodes[1].mediaFormat, .unsupported(reason: "缺少播放地址"))
        XCTAssertEqual(sources[0].id, 0)
        XCTAssertEqual(sources[2].id, 2)
    }

    func testPlaySourcesBareURLAndMissingNames() {
        let sources = CMSResponseParser.parsePlaySources(playFrom: nil, playURL: "https://cdn.example.com/a.mp4#第2集$https://cdn.example.com/b.mp4")
        XCTAssertEqual(sources.count, 1)
        XCTAssertEqual(sources[0].name, "线路 1")
        XCTAssertEqual(sources[0].episodes[0].title, "01")
        XCTAssertEqual(sources[0].episodes[0].rawURL, "https://cdn.example.com/a.mp4")
        XCTAssertEqual(sources[0].episodes[1].title, "第2集")
        XCTAssertTrue(CMSResponseParser.parsePlaySources(playFrom: "x", playURL: "").isEmpty)
    }

    // MARK: - Detail

    func testParsesStandardDetail() throws {
        let json = """
        {
          "code": 1,
          "list": [
            {
              "vod_id": 101,
              "vod_name": "星海航线",
              "vod_pic": "posters/101.png",
              "vod_remarks": "全2集",
              "vod_year": "2026",
              "vod_area": "本地",
              "vod_lang": "中文",
              "vod_score": "8.6",
              "vod_director": "测试导演",
              "vod_actor": "甲, 乙",
              "vod_content": "<p>第一段&nbsp;内容</p><br/>第二段 &amp; 结尾",
              "vod_time": "2026-12-21 10:00:00",
              "type_name": "科幻",
              "vod_play_from": "本地 MP4$$$HLS 流",
              "vod_play_url": "第1集$https://media.example.com/sample.mp4#第2集$https://media.example.com/sample2.mp4$$$第1集$https://media.example.com/sample.m3u8"
            }
          ]
        }
        """
        let base = URL(string: "https://cms.example.com/api.php/provide/vod/")!
        let detail = try CMSResponseParser.parseDetail(from: Data(json.utf8), baseURL: base)
        XCTAssertEqual(detail.summary.id, "101")
        XCTAssertEqual(detail.summary.name, "星海航线")
        XCTAssertEqual(detail.summary.posterURL?.absoluteString, "https://cms.example.com/api.php/provide/vod/posters/101.png")
        XCTAssertEqual(detail.content, "第一段 内容\n第二段 & 结尾")
        XCTAssertEqual(detail.director, "测试导演")
        XCTAssertEqual(detail.actors, "甲, 乙")
        XCTAssertEqual(detail.area, "本地")
        XCTAssertEqual(detail.language, "中文")
        XCTAssertEqual(detail.score, "8.6")
        XCTAssertEqual(detail.updatedAt, "2026-12-21 10:00:00")
        XCTAssertEqual(detail.playSources.count, 2)
        XCTAssertEqual(detail.playSources[0].name, "本地 MP4")
        XCTAssertEqual(detail.playSources[0].episodes.count, 2)
        XCTAssertEqual(detail.playSources[1].name, "HLS 流")
        XCTAssertEqual(detail.playSources[1].episodes.first?.mediaFormat, .m3u8)
    }

    func testParsesDetailVariantWrappers() throws {
        let directData = """
        {"code":1,"data":{"id":301,"title":"直接 data","content":"简介","playFrom":"m3u8","playUrl":"正片$https://cdn.example.com/301.m3u8"}}
        """
        let detail1 = try CMSResponseParser.parseDetail(from: Data(directData.utf8))
        XCTAssertEqual(detail1.summary.id, "301")
        XCTAssertEqual(detail1.summary.name, "直接 data")
        XCTAssertEqual(detail1.playSources.first?.episodes.first?.rawURL, "https://cdn.example.com/301.m3u8")

        let dataList = """
        {"code":1,"data":{"list":[{"vod_id":"302","vod_name":"data.list 详情","vod_play_from":["线路A"],"vod_play_url":["第1集$https://cdn.example.com/302.mp4"]}]}}
        """
        let detail2 = try CMSResponseParser.parseDetail(from: Data(dataList.utf8))
        XCTAssertEqual(detail2.summary.id, "302")
        XCTAssertEqual(detail2.playSources.first?.name, "线路A")
        XCTAssertEqual(detail2.playSources.first?.episodes.count, 1)

        let nestedVod = #"{"code":1,"data":{"vod":{"vod_id":303,"vod_name":"data.vod","play_url":"https://cdn.example.com/303.mp4"}}}"#
        let detail3 = try CMSResponseParser.parseDetail(from: Data(nestedVod.utf8))
        XCTAssertEqual(detail3.summary.name, "data.vod")
        XCTAssertEqual(detail3.playSources.first?.name, "线路 1")
    }

    func testDetailWithoutPlayURLHasNoSources() throws {
        let json = #"{"code":1,"list":[{"vod_id":1,"vod_name":"无源影片","vod_content":"暂无"}]}"#
        let detail = try CMSResponseParser.parseDetail(from: Data(json.utf8))
        XCTAssertTrue(detail.playSources.isEmpty)
        XCTAssertEqual(detail.summary.name, "无源影片")
    }

    func testDetailErrorInputs() {
        XCTAssertThrowsError(try CMSResponseParser.parseDetail(from: Data(#"{"code":1,"list":[]}"#.utf8))) { error in
            XCTAssertEqual(error as? CMSError, .emptyDetail("接口未返回该影片详情"))
        }
        XCTAssertThrowsError(try CMSResponseParser.parseDetail(from: Data(#"{"code":0,"msg":"影片不存在"}"#.utf8))) { error in
            XCTAssertEqual(error as? CMSError, .apiError("影片不存在"))
        }
        XCTAssertThrowsError(try CMSResponseParser.parseDetail(from: Data(#"{"code":1,"data":{}}"#.utf8))) { error in
            guard case .invalidResponse = error as? CMSError else {
                return XCTFail("Expected invalidResponse, got \(error)")
            }
        }
        XCTAssertThrowsError(try CMSResponseParser.parseDetail(from: Data("oops".utf8))) { error in
            XCTAssertEqual(error as? CMSError, .apiError("接口返回：oops"))
        }
    }

    func testPageindexAliasFromRealTaopianResponse() throws {
        let json = #"{"pageindex":1,"pagecount":3228,"pagesize":30,"recordcount":96834,"class":[{"type_id":1,"type_name":"电影"}],"list":[{"vod_id":1540121,"vod_name":"双城记 2026"}]}"#
        let page = try CMSResponseParser.parseList(from: Data(json.utf8))
        XCTAssertEqual(page.page, 1)
        XCTAssertEqual(page.pageCount, 3228)
        XCTAssertEqual(page.items.first?.id, "1540121")
    }
}
