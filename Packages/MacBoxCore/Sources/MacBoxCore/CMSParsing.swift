import Foundation

/// Tolerant parser for Apple CMS JSON responses (`ac=list`, `ac=videolist`,
/// `ac=detail`). Supports common wrappers and field aliases across maccms-style
/// deployments.
public enum CMSResponseParser {
    // MARK: - Categories

    public static func parseCategories(from data: Data) throws -> [CMSCategory] {
        let root = try decodeJSON(data)
        try checkAPIError(root)

        let classValue = findClassValue(in: root)
        let rawItems: [JSONValue]
        if let value = classValue {
            guard let array = value.arrayValue else {
                throw CMSError.invalidResponse("class 字段不是数组")
            }
            rawItems = array
        } else if let dataArray = root["data"]?.arrayValue {
            rawItems = dataArray
        } else {
            return []
        }

        var categories: [CMSCategory] = []
        var seenIDs = Set<String>()
        for item in rawItems {
            guard let object = item.objectValue else { continue }
            guard let id = firstString(object, ["type_id", "typeId", "id", "tid", "value"]) else { continue }
            let rawName = firstString(object, ["type_name", "typeName", "name", "title", "label"], stripHTML: true)
            let name = (rawName?.isEmpty == false) ? rawName! : "分类 \(id)"
            if seenIDs.insert(id).inserted {
                categories.append(CMSCategory(id: id, name: name))
            }
        }
        return categories
    }

    private static func findClassValue(in root: JSONValue) -> JSONValue? {
        let keys = ["class", "classes", "types", "type_list"]
        for key in keys {
            if let value = root[key], !isNull(value) { return value }
        }
        if let data = root["data"], let dataObject = data.objectValue {
            for key in keys {
                if let value = dataObject[key], !isNull(value) { return value }
            }
        }
        return nil
    }

    // MARK: - List / Search

    public static func parseList(from data: Data, baseURL: URL? = nil) throws -> CMSPage {
        let root = try decodeJSON(data)
        try checkAPIError(root)

        let located = try locateList(in: root)
        let rawItems: [JSONValue]
        var metadataContainer = root
        if let located {
            rawItems = located.elements
            metadataContainer = located.metadataContainer
        } else if root["class"] != nil || root["classes"] != nil {
            // A categories-only response is a valid empty page.
            rawItems = []
        } else if let error = root.nonEmptyString("error") ?? root.nonEmptyString("err") {
            throw CMSError.apiError(error)
        } else {
            throw CMSError.invalidResponse("响应缺少 list 数组")
        }

        var items: [CMSVideoSummary] = []
        for raw in rawItems {
            if let summary = parseSummary(raw, baseURL: baseURL) {
                items.append(summary)
            }
        }
        if !rawItems.isEmpty && items.isEmpty {
            throw CMSError.invalidResponse("列表条目缺少可识别的影片字段（需要 id 与名称）")
        }

        // FongMi/TV's CMS result parser reads the standard `page`/`pagecount`
        // fields; some real deployments (e.g. taopianapi) expose `pageindex`
        // and `recordcount` instead, which are accepted here as aliases.
        let page = max(1, metaInt(metadataContainer, root: root, keys: ["page", "pageindex", "current_page", "curpage"]) ?? 1)
        let limit = metaInt(metadataContainer, root: root, keys: ["limit", "page_size", "pagesize"])
        let total = metaInt(metadataContainer, root: root, keys: ["total", "recordcount", "total_count", "count"])
        var pageCount = metaInt(metadataContainer, root: root, keys: ["pagecount", "page_count", "pages", "totalpages", "total_pages"]) ?? 0
        if pageCount == 0, let total, let limit, limit > 0 {
            pageCount = Int(ceil(Double(total) / Double(limit)))
        }
        if pageCount < page {
            pageCount = page
        }
        return CMSPage(items: items, page: page, pageCount: pageCount, total: total, limit: limit)
    }

    private static func locateList(in root: JSONValue) throws -> (elements: [JSONValue], metadataContainer: JSONValue)? {
        if let listValue = root["list"] {
            guard let array = listValue.arrayValue else {
                throw CMSError.invalidResponse("list 字段不是数组")
            }
            return (array, root)
        }
        if let dataValue = root["data"] {
            switch dataValue {
            case .array(let array):
                return (array, root)
            case .object(let dataObject):
                if let listValue = dataObject["list"] {
                    guard let array = listValue.arrayValue else {
                        throw CMSError.invalidResponse("data.list 字段不是数组")
                    }
                    return (array, dataValue)
                }
                if let videosValue = dataObject["videos"] {
                    guard let array = videosValue.arrayValue else {
                        throw CMSError.invalidResponse("data.videos 字段不是数组")
                    }
                    return (array, dataValue)
                }
                return nil
            default:
                return nil
            }
        }
        if let resultObject = root["result"]?.objectValue, let listValue = resultObject["list"] {
            guard let array = listValue.arrayValue else {
                throw CMSError.invalidResponse("result.list 字段不是数组")
            }
            return (array, root["result"] ?? root)
        }
        return nil
    }

    private static func metaInt(_ container: JSONValue, root: JSONValue, keys: [String]) -> Int? {
        for key in keys {
            if let value = container.int(key) { return value }
        }
        for key in keys {
            if let value = root.int(key) { return value }
        }
        if let data = root["data"]?.objectValue {
            for key in keys {
                if let value = JSONValue.object(data).int(key) { return value }
            }
        }
        return nil
    }

    // MARK: - Detail

    public static func parseDetail(from data: Data, baseURL: URL? = nil) throws -> CMSVideoDetail {
        let root = try decodeJSON(data)
        try checkAPIError(root)

        guard let videoValue = try locateDetail(in: root) else {
            throw CMSError.invalidResponse("响应缺少影片详情")
        }
        guard let object = videoValue.objectValue else {
            throw CMSError.invalidResponse("影片详情不是 JSON 对象")
        }
        guard let summary = parseSummary(videoValue, baseURL: baseURL) else {
            throw CMSError.invalidResponse("详情缺少影片 ID 或名称")
        }

        let content = firstString(object, ["vod_content", "content", "vod_blurb", "vod_des", "description", "intro"], stripHTML: true, preserveLineBreaks: true)
        let director = firstString(object, ["vod_director", "director"], stripHTML: true)
        let actors = firstString(object, ["vod_actor", "actor", "actors"], stripHTML: true)
        let area = firstString(object, ["vod_area", "area", "vod_country"], stripHTML: true)
        let language = firstString(object, ["vod_lang", "lang", "language"], stripHTML: true)
        let score = firstString(object, ["vod_score", "score", "rating"])
        let updatedAt = firstString(object, ["vod_time", "update_time", "vod_pubdate", "pubdate", "vod_addtime", "last"])

        let playFrom = looseJoinedString(object["vod_play_from"] ?? object["play_from"] ?? object["playFrom"])
        let playURL = looseJoinedString(object["vod_play_url"] ?? object["play_url"] ?? object["playUrl"])
        let sources = parsePlaySources(playFrom: playFrom, playURL: playURL)

        return CMSVideoDetail(
            summary: summary,
            content: content,
            director: director,
            actors: actors,
            area: area,
            language: language,
            score: score,
            updatedAt: updatedAt,
            playSources: sources
        )
    }

    private static func locateDetail(in root: JSONValue) throws -> JSONValue? {
        if let listValue = root["list"] {
            guard let array = listValue.arrayValue else {
                if let object = listValue.objectValue { return JSONValue.object(object) }
                throw CMSError.invalidResponse("list 字段不是数组或对象")
            }
            guard let first = array.first else {
                throw CMSError.emptyDetail("接口未返回该影片详情")
            }
            return first
        }
        if let dataValue = root["data"] {
            switch dataValue {
            case .array(let array):
                guard let first = array.first else {
                    throw CMSError.emptyDetail("接口未返回该影片详情")
                }
                return first
            case .object(let dataObject):
                if let listValue = dataObject["list"] {
                    guard let array = listValue.arrayValue else {
                        throw CMSError.invalidResponse("data.list 字段不是数组")
                    }
                    guard let first = array.first else {
                        throw CMSError.emptyDetail("接口未返回该影片详情")
                    }
                    return first
                }
                if looksLikeVideo(dataObject) {
                    return JSONValue.object(dataObject)
                }
                if let vod = dataObject["vod"], let vodObject = vod.objectValue {
                    return JSONValue.object(vodObject)
                }
                return nil
            default:
                return nil
            }
        }
        if looksLikeVideo(root.objectValue ?? [:]) {
            return root
        }
        return nil
    }

    // MARK: - Play URLs

    /// Parses the `vod_play_from` / `vod_play_url` pair into play sources and
    /// episodes. `vod_play_url` groups are separated by `$$$`, episodes inside a
    /// group by `#`, and each episode is `title$url` (or a bare URL).
    public static func parsePlaySources(playFrom: String?, playURL: String?) -> [CMSPlaySource] {
        guard let rawURL = playURL?.trimmingCharacters(in: .whitespacesAndNewlines), !rawURL.isEmpty else {
            return []
        }
        let fromParts = (playFrom ?? "")
            .components(separatedBy: "$$$")
            .map { HTMLText.plain($0) }
        let urlGroups = rawURL.components(separatedBy: "$$$")

        var sources: [CMSPlaySource] = []
        for (groupIndex, group) in urlGroups.enumerated() {
            let episodes = parseEpisodes(group)
            guard !episodes.isEmpty else { continue }
            var name = groupIndex < fromParts.count ? fromParts[groupIndex] : ""
            if name.isEmpty {
                name = "线路 \(sources.count + 1)"
            }
            sources.append(CMSPlaySource(id: sources.count, name: name, episodes: episodes))
        }
        return sources
    }

    /// Adapted from FongMi/TV `Flag.setEpisodes` (GPL-3.0, commit 0ca6ece):
    /// split episodes on `#`, split each item on the first `$` only, fall back
    /// to a zero-padded episode number for untitled entries, and drop duplicate
    /// (title, URL) pairs while preserving order.
    private static func parseEpisodes(_ group: String) -> [CMSEpisode] {
        let lines = group.components(separatedBy: "#")
        var episodes: [CMSEpisode] = []
        var seen = Set<String>()
        for rawLine in lines {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty else { continue }
            let number = String(format: "%02d", episodes.count + 1)
            let title: String
            let url: String
            if let dollarIndex = line.firstIndex(of: "$") {
                let rawTitle = String(line[..<dollarIndex])
                let rawURL = String(line[line.index(after: dollarIndex)...])
                title = HTMLText.plain(rawTitle)
                url = rawURL.trimmingCharacters(in: .whitespacesAndNewlines)
            } else if line.contains("://") || line.hasPrefix("//") {
                title = number
                url = line
            } else {
                title = HTMLText.plain(line)
                url = ""
            }
            let finalTitle = title.isEmpty ? number : title
            let identity = "\(finalTitle)\u{1F}\(url)"
            guard seen.insert(identity).inserted else { continue }
            episodes.append(CMSEpisode(id: episodes.count, title: finalTitle, rawURL: url))
        }
        return episodes
    }

    // MARK: - Shared helpers

    private static func parseSummary(_ value: JSONValue, baseURL: URL?) -> CMSVideoSummary? {
        guard let object = value.objectValue else { return nil }
        guard let id = firstString(object, ["vod_id", "id", "video_id", "vid", "vodId"]) else {
            return nil
        }
        guard let name = firstString(object, ["vod_name", "name", "title", "vodName"], stripHTML: true) else {
            return nil
        }
        var posterURL: URL?
        if let rawPoster = firstString(object, ["vod_pic", "pic", "cover", "vod_pic_thumb", "poster", "img", "vodPic"]) {
            posterURL = resolveURLString(rawPoster, baseURL: baseURL)
        }
        let remarks = firstString(object, ["vod_remarks", "remarks", "note", "vod_note", "vod_serial", "state"], stripHTML: true)
        let year = firstString(object, ["vod_year", "year"], stripHTML: true)
        let typeName = firstString(object, ["type_name", "typeName", "vod_class"], stripHTML: true)
        let categoryId = firstString(object, ["type_id", "typeId"])
        return CMSVideoSummary(
            id: id,
            name: name,
            posterURL: posterURL,
            remarks: remarks,
            year: year,
            typeName: typeName,
            categoryId: categoryId
        )
    }

    private static func looksLikeVideo(_ object: [String: JSONValue]) -> Bool {
        let hasID = firstString(object, ["vod_id", "id", "video_id", "vid", "vodId"]) != nil
        let hasName = firstString(object, ["vod_name", "name", "title", "vodName"], stripHTML: true) != nil
        return hasID && hasName
    }

    private static func firstString(
        _ object: [String: JSONValue],
        _ keys: [String],
        stripHTML: Bool = false,
        preserveLineBreaks: Bool = false
    ) -> String? {
        for key in keys {
            guard let value = object[key], let raw = value.looseString else { continue }
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let text = stripHTML ? HTMLText.plain(trimmed, preservingLineBreaks: preserveLineBreaks) : trimmed
            if !text.isEmpty { return text }
        }
        return nil
    }

    private static func looseJoinedString(_ value: JSONValue?) -> String? {
        guard let value else { return nil }
        switch value {
        case .string(let text):
            return text
        case .number(let number):
            return JSONValue.number(number).looseString
        case .bool(let flag):
            return flag ? "1" : "0"
        case .array(let array):
            return array.compactMap { $0.looseString }.joined(separator: "$$$")
        case .object, .null:
            return nil
        }
    }

    private static func isNull(_ value: JSONValue) -> Bool {
        if case .null = value { return true }
        return false
    }

    private static func resolveURLString(_ raw: String, baseURL: URL?) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if text.hasPrefix("//") {
            text = "https:" + text
        }
        text = text.replacingOccurrences(of: " ", with: "%20")
        if let url = URL(string: text), let scheme = url.scheme, !scheme.isEmpty {
            return url
        }
        if let baseURL, let url = URL(string: text, relativeTo: baseURL)?.absoluteURL {
            return url
        }
        return nil
    }

    private static func checkAPIError(_ root: JSONValue) throws {
        if let code = root.int("code"), code == 0 {
            let message = root.nonEmptyString("msg")
                ?? root.nonEmptyString("message")
                ?? root.nonEmptyString("error")
                ?? "code=0"
            throw CMSError.apiError(message)
        }
        if root["list"] == nil, root["class"] == nil, root["classes"] == nil, root["data"] == nil {
            if let error = root.nonEmptyString("error") ?? root.nonEmptyString("err") {
                throw CMSError.apiError(error)
            }
        }
    }

    static func decodeJSON(_ data: Data) throws -> JSONValue {
        guard !data.isEmpty else {
            throw CMSError.invalidJSON("响应内容为空")
        }
        guard var text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .utf16) else {
            throw CMSError.invalidJSON("响应不是可解码的文本")
        }
        if text.hasPrefix("\u{FEFF}") {
            text.removeFirst()
        }
        var trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw CMSError.invalidJSON("响应内容为空")
        }

        // Support JSONP wrappers such as `callback({...});`.
        if !trimmed.hasPrefix("{") && !trimmed.hasPrefix("["),
           let open = trimmed.firstIndex(of: "("),
           let close = trimmed.lastIndex(of: ")"),
           open < close {
            let prefix = trimmed[..<open].trimmingCharacters(in: .whitespacesAndNewlines)
            if !prefix.isEmpty, prefix.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" || $0 == "$" || $0 == "." }) {
                trimmed = String(trimmed[trimmed.index(after: open)..<close]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }

        let first = trimmed.first
        guard first == "{" || first == "[" else {
            let lower = trimmed.lowercased()
            if lower.hasPrefix("<!doctype html") || lower.hasPrefix("<html") || lower.hasPrefix("<") {
                throw CMSError.invalidJSON("接口返回了 HTML 页面而不是 JSON（可能是错误页、防盗链或接口地址错误）")
            }
            // Some real CMS deployments answer unsupported actions with a
            // short plain-text message (e.g. "暂不支持搜索") and HTTP 200.
            // Surface that message instead of a misleading JSON parse error.
            if trimmed.count <= 120, !trimmed.contains("\n") {
                throw CMSError.apiError("接口返回：\(trimmed)")
            }
            throw CMSError.invalidJSON("接口返回内容不是 JSON（格式错误）")
        }
        guard let jsonData = trimmed.data(using: .utf8) else {
            throw CMSError.invalidJSON("响应不是有效的 UTF-8")
        }
        do {
            let value = try JSONDecoder().decode(JSONValue.self, from: jsonData)
            guard value.objectValue != nil else {
                throw CMSError.invalidJSON("JSON 根节点不是对象")
            }
            return value
        } catch let error as CMSError {
            throw error
        } catch {
            throw CMSError.invalidJSON("JSON 解析失败（\(Self.conciseError(error))）")
        }
    }

    private static func conciseError(_ error: Error) -> String {
        if let decodingError = error as? DecodingError {
            switch decodingError {
            case .dataCorrupted(let context):
                return context.debugDescription
            case .keyNotFound(_, let context):
                return context.debugDescription
            case .typeMismatch(_, let context):
                return context.debugDescription
            case .valueNotFound(_, let context):
                return context.debugDescription
            @unknown default:
                return decodingError.localizedDescription
            }
        }
        return error.localizedDescription
    }
}
