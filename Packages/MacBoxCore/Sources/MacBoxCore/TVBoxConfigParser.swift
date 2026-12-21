import Foundation

/// Parses TVBox-style JSON configuration into sites plus an explicit
/// compatibility decision for every site. Unsupported sites are represented
/// honestly instead of being silently dropped or marked as loaded.
public enum TVBoxConfigParser {
    public static func parse(data: Data) throws -> TVBoxConfig {
        let text = try decodeText(from: data)
        return try parse(jsonString: text)
    }

    /// Decodes raw config bytes the way FongMi/TV's `Decoder.verify` does:
    /// plain JSON/JSONC, or an image/byte wrapper containing an 8-char marker
    /// followed by `**` and a base64 JSON payload. Also strips JSON `//` and
    /// `/* */` comments (valid in TVBox configs, including 饭太硬). Attribution
    /// and license details are recorded in THIRD_PARTY_NOTICES.md.
    public static func decodeText(from data: Data) throws -> String {
        guard !data.isEmpty else { throw TVBoxConfigError.emptyContent }
        let lossy = String(decoding: data, as: UTF8.self)
        if let unwrapped = TVBoxConfigDecoder.unwrapBase64Payload(lossy) {
            return TVBoxConfigDecoder.normalize(unwrapped)
        }
        if let utf8 = String(data: data, encoding: .utf8) {
            return TVBoxConfigDecoder.normalize(utf8)
        }
        if let utf16 = String(data: data, encoding: .utf16) {
            return TVBoxConfigDecoder.normalize(utf16)
        }
        throw TVBoxConfigError.invalidEncoding
    }

    public static func parse(jsonString: String) throws -> TVBoxConfig {
        let cleaned = TVBoxConfigDecoder.normalize(jsonString)
        let trimmed = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw TVBoxConfigError.emptyContent }
        guard let data = trimmed.data(using: .utf8) else {
            throw TVBoxConfigError.invalidEncoding
        }
        let value: JSONValue
        do {
            value = try JSONDecoder().decode(JSONValue.self, from: data)
        } catch {
            throw TVBoxConfigError.invalidJSON(Self.conciseJSONError(error))
        }
        return try parse(json: value)
    }

    public static func parse(json: JSONValue) throws -> TVBoxConfig {
        guard let root = json.objectValue else {
            throw TVBoxConfigError.invalidRoot
        }
        guard let sitesValue = root["sites"] else {
            throw TVBoxConfigError.missingSites
        }
        guard let siteValues = sitesValue.arrayValue else {
            throw TVBoxConfigError.invalidSites
        }

        var sites: [TVBoxSite] = []
        var warnings: [String] = []
        for (index, value) in siteValues.enumerated() {
            guard let object = value.objectValue else {
                warnings.append("已忽略第 \(index + 1) 个不是对象的站点条目")
                continue
            }
            sites.append(parseSite(object: object, index: index))
        }

        let name = root.nonEmptyString("name")?.trimmingCharacters(in: .whitespacesAndNewlines)
        let author = root.nonEmptyString("author")?.trimmingCharacters(in: .whitespacesAndNewlines)
        let parseCount = root.array("parses")?.count ?? 0
        return TVBoxConfig(
            name: name,
            author: author,
            sites: sites,
            parseCount: parseCount,
            warnings: warnings
        )
    }

    private static func parseSite(object: [String: JSONValue], index: Int) -> TVBoxSite {
        let key = object.nonEmptyString("key") ?? ""
        let rawName = object.nonEmptyString("name")
        let api = object.nonEmptyString("api") ?? ""
        let type = object["type"]?.looseString?.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = rawName ?? (key.isEmpty ? "未命名站点" : key)
        let jar = object.nonEmptyString("jar")
        let ext = object.nonEmptyString("ext")

        let compatibility = SiteClassifier.classify(
            key: key,
            type: type,
            api: api,
            jar: jar
        )

        return TVBoxSite(
            key: key,
            name: name,
            type: (type?.isEmpty ?? true) ? nil : type,
            api: api,
            searchable: object.bool("searchable") ?? true,
            quickSearch: object.bool("quickSearch") ?? false,
            filterable: object.bool("filterable") ?? false,
            jar: jar,
            ext: ext,
            compatibility: compatibility
        )
    }

    private static func conciseJSONError(_ error: Error) -> String {
        if let decodingError = error as? DecodingError {
            switch decodingError {
            case .dataCorrupted(let context):
                return context.debugDescription
            case .keyNotFound(let key, let context):
                return "缺少字段 \(key.stringValue)（\(context.debugDescription)）"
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

/// Small compatibility decoder adapted from FongMi/TV
/// `catvod/.../utils/Decoder.java` (GPL-3.0, commit 0ca6ece):
/// - strips optional UTF-8 BOM;
/// - detects the `[A-Za-z0-9]{8}\*\*<base64>` wrapper used by
///   饭太硬-style configs where JSON is appended to an image;
/// - removes JSON comments outside string literals.
enum TVBoxConfigDecoder {
    private static let base64Marker = try! NSRegularExpression(pattern: "[A-Za-z0-9]{8}\\*\\*")

    static func normalize(_ text: String) -> String {
        var value = text
        if value.hasPrefix("\u{FEFF}") { value.removeFirst() }
        return stripComments(value)
    }

    static func unwrapBase64Payload(_ text: String) -> String? {
        let ns = text as NSString
        guard let match = base64Marker.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else {
            return nil
        }
        let payload = ns.substring(from: match.range.location + match.range.length)
        guard let data = Data(base64Encoded: payload, options: [.ignoreUnknownCharacters]),
              let decoded = String(data: data, encoding: .utf8),
              decoded.contains("\"sites\"") else {
            return nil
        }
        return decoded
    }

    static func stripComments(_ text: String) -> String {
        // Work on Unicode scalars, not Character: Swift treats CRLF as one
        // grapheme and attaches variation selectors (e.g. \u{FE0F}) to the
        // preceding quote, which would desync a Character-based scanner.
        let scalars = Array(text.unicodeScalars)
        var out = String.UnicodeScalarView()
        out.reserveCapacity(scalars.count)
        var i = 0
        var inString = false
        var escaped = false
        while i < scalars.count {
            let scalar = scalars[i]
            let value = scalar.value
            if inString {
                out.append(scalar)
                if escaped {
                    escaped = false
                } else if value == 92 { // backslash
                    escaped = true
                } else if value == 34 { // double quote
                    inString = false
                }
                i += 1
                continue
            }
            if value == 34 { // double quote
                inString = true
                out.append(scalar)
                i += 1
                continue
            }
            if value == 47, i + 1 < scalars.count, scalars[i + 1].value == 47 { // //
                i += 2
                while i < scalars.count, scalars[i].value != 10, scalars[i].value != 13 { i += 1 }
                continue
            }
            if value == 47, i + 1 < scalars.count, scalars[i + 1].value == 42 { // /*
                i += 2
                while i + 1 < scalars.count, !(scalars[i].value == 42 && scalars[i + 1].value == 47) {
                    if scalars[i].value == 10 || scalars[i].value == 13 { out.append(scalars[i]) }
                    i += 1
                }
                i = min(i + 2, scalars.count)
                continue
            }
            out.append(scalar)
            i += 1
        }
        return String(out)
    }
}

/// Decides whether a site can be executed by the built-in Apple CMS JSON
/// provider. The classification is intentionally conservative: only HTTP(S)
/// sites explicitly typed as CMS JSON are marked supported.
public enum SiteClassifier {
    public static func classify(key: String, type: String?, api: String, jar: String?) -> SiteCompatibility {
        let lowerKey = key.lowercased()
        let lowerAPI = api.lowercased()
        let lowerType = (type ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let lowerJar = (jar ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        // Targeted native compatibility for the 饭太硬 玩偶哥哥 site.
        // This adapts the public protocol used by the site instead of trying
        // to execute the closed Android WoGGGuard JAR/DEX.
        if lowerAPI.contains("wogg") { 
            return .woggCloud(baseURL: URL(string: "https://www.wogg.net")!)
        }

        // Spider markers take precedence over a misleading `type`.
        if lowerKey.hasPrefix("csp_") || lowerAPI.hasPrefix("csp_") {
            return .unsupported(SiteUnsupportedReason(
                kind: .cspSpider,
                code: "csp_ 爬虫",
                message: "该站点使用 csp_ 爬虫协议，需要 TVBox 爬虫运行时和对应扩展，当前版本无法执行。"
            ))
        }

        if isJarOrDex(lowerAPI) || isJarOrDex(lowerJar) {
            return .unsupported(SiteUnsupportedReason(
                kind: .jarDexSpider,
                code: "JAR/DEX 爬虫",
                message: "该站点依赖 JAR/DEX 爬虫扩展，需要 Java/DEX 运行时，当前版本无法执行。"
            ))
        }

        if isPython(lowerAPI) || isPython(lowerJar) || lowerKey.hasPrefix("py_") || lowerType == "python" || lowerType == "py" {
            return .unsupported(SiteUnsupportedReason(
                kind: .pythonSpider,
                code: "Python 爬虫",
                message: "该站点依赖 Python spider 脚本，当前版本不内置 Python 运行时，无法执行。"
            ))
        }

        if lowerType == "0" || lowerType == "xml" {
            return .unsupported(SiteUnsupportedReason(
                kind: .xmlCMS,
                code: "XML 接口",
                message: "该站点是 XML 苹果 CMS 接口（type=0），当前版本只实现 JSON 接口，尚未支持 XML 解析。"
            ))
        }

        if lowerType == "3" {
            return .unsupported(SiteUnsupportedReason(
                kind: .cspSpider,
                code: "爬虫类型 (type=3)",
                message: "该站点声明为 TVBox 爬虫类型（type=3），需要 csp_、JAR/DEX 或远程爬虫运行时，当前版本无法执行。"
            ))
        }

        if lowerType == "2" || lowerType == "4" || lowerType == "remote" {
            return .unsupported(SiteUnsupportedReason(
                kind: .remoteSpider,
                code: "远程爬虫 (type=\(lowerType))",
                message: "该站点使用远程爬虫或特殊解析类型（type=\(lowerType)），需要额外运行时，当前版本无法执行。"
            ))
        }

        if !(lowerType == "1" || lowerType == "json" || lowerType == "cms") {
            if lowerType.isEmpty {
                return .unsupported(SiteUnsupportedReason(
                    kind: .unknownType,
                    code: "缺少 type",
                    message: "该站点没有声明 type，无法确认是否为苹果 CMS JSON 接口；当前版本仅支持 type=1 的 HTTP(S) JSON 接口。"
                ))
            }
            return .unsupported(SiteUnsupportedReason(
                kind: .unknownType,
                code: "特殊类型 (type=\(type ?? ""))",
                message: "该站点使用未知的接口类型（type=\(type ?? "")），当前版本无法执行。"
            ))
        }

        guard !api.isEmpty else {
            return .unsupported(SiteUnsupportedReason(
                kind: .missingAPI,
                code: "缺少 api",
                message: "该站点缺少 api 字段，无法请求数据。"
            ))
        }

        guard let url = normalizedHTTPURL(api) else {
            return .unsupported(SiteUnsupportedReason(
                kind: .invalidAPI,
                code: "无效 api",
                message: "该站点的 api 不是有效的 HTTP(S) 地址（\(api)），当前版本只支持基于 HTTP(S) 的苹果 CMS JSON 接口。"
            ))
        }

        return .appleCMSJSON(baseURL: url)
    }

    static func normalizedHTTPURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, var components = URLComponents(string: trimmed) else { return nil }
        guard let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        guard let host = components.host, !host.isEmpty else { return nil }
        components.scheme = scheme
        components.fragment = nil
        return components.url
    }

    private static func isJarOrDex(_ value: String) -> Bool {
        guard !value.isEmpty else { return false }
        let path = value.components(separatedBy: CharacterSet(charactersIn: "?#")).first ?? value
        return path.hasSuffix(".jar") || path.hasSuffix(".dex")
    }

    private static func isPython(_ value: String) -> Bool {
        guard !value.isEmpty else { return false }
        let path = value.components(separatedBy: CharacterSet(charactersIn: "?#")).first ?? value
        return path.hasSuffix(".py") || path.contains("python")
    }
}
