import Foundation

// MARK: - Shared Quark/UC share protocol

/// Transport-level failure shared by the Quark/UC public share endpoints.
/// Quark and UC use the same gateway response envelope (`status`/`code`/
/// `message`), so one parser serves both clients and can be ported to Dart as
/// a small state machine.
public enum ShareCloudCoreError: Error, Equatable, Sendable {
    case network(String)
    case httpStatus(Int)
    case notAuthenticated
    case rateLimited
    case invalidResponse(String)
    case apiError(httpStatus: Int, apiStatus: Int?, code: Int?, message: String)
    case emptyShare(String)
}

public struct ShareCloudProtocolConfig: Sendable {
    public let provider: CloudDriveProviderKind
    public let shortProviderName: String
    public let baseURL: URL
    public let userAgent: String
    public let origin: String
    public let referer: String
    public let pageSize: Int
    public let sort: String
    public let supportVisitLimitPrivateShare: Bool
    public let timeout: TimeInterval
    public let defaultQuery: @Sendable () -> [String: String]

    public init(
        provider: CloudDriveProviderKind,
        shortProviderName: String,
        baseURL: URL,
        userAgent: String,
        origin: String,
        referer: String,
        pageSize: Int = 100,
        sort: String = "file_type:asc,file_name:asc",
        supportVisitLimitPrivateShare: Bool = true,
        timeout: TimeInterval = 25,
        defaultQuery: @escaping @Sendable () -> [String: String]
    ) {
        self.provider = provider
        self.shortProviderName = shortProviderName
        self.baseURL = baseURL
        self.userAgent = userAgent
        self.origin = origin
        self.referer = referer
        self.pageSize = pageSize
        self.sort = sort
        self.supportVisitLimitPrivateShare = supportVisitLimitPrivateShare
        self.timeout = timeout
        self.defaultQuery = defaultQuery
    }

    public static let quark = ShareCloudProtocolConfig(
        provider: .quark,
        shortProviderName: "夸克",
        baseURL: URL(string: "https://drive.quark.cn/1/clouddrive")!,
        userAgent: QuarkClient.userAgent,
        origin: "https://pan.quark.cn",
        referer: "https://pan.quark.cn/",
        defaultQuery: {
            [
                "pr": "ucpro",
                "fr": "pc",
                "uc_param_str": "",
                "__t": String(Int(Date().timeIntervalSince1970 * 1000)),
                "__dt": "1000"
            ]
        }
    )

    public static let uc = ShareCloudProtocolConfig(
        provider: .uc,
        shortProviderName: "UC网盘",
        baseURL: URL(string: "https://pc-api.uc.cn/1/clouddrive")!,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
        origin: "https://drive.uc.cn",
        referer: "https://drive.uc.cn/",
        pageSize: 50,
        supportVisitLimitPrivateShare: false,
        defaultQuery: {
            ["pr": "UCBrowser", "fr": "pc"]
        }
    )
}

public struct ShareCloudToken: Equatable, Sendable, CustomStringConvertible {
    let stoken: String
    public let title: String
    public let shareID: String

    public var description: String {
        "ShareCloudToken(shareID: \(shareID), title: \(title), stoken: redacted)"
    }
}

public struct ShareCloudFileRecord: Equatable, Sendable {
    public let fid: String
    public let fileName: String
    public let isDirectory: Bool
    public let size: Int64
    public let formatType: String
    public let parentFID: String
    public let relativePath: String
    public let shareFidToken: String
    public let category: Int?

    public var isVideo: Bool {
        if isDirectory { return false }
        return CloudDriveVideoExtensions.isVideo(
            fileName: fileName,
            formatType: formatType,
            category: category
        )
    }
}

public struct ShareCloudListingResult: Equatable, Sendable {
    public let token: ShareCloudToken
    public let files: [ShareCloudFileRecord]
    public let skippedDirectoryCount: Int
}

public struct ShareCloudPreview: Equatable, Sendable {
    public let url: URL
    public let format: String
    public let resolution: String?
    public let width: Int?
    public let height: Int?
    public let duration: Double?
    public let size: Int64?
    public let codec: String?
    public let right: String?
    public let transcodingStatus: String?
}

public struct ShareCloudProtocolCore: Sendable {
    public let config: ShareCloudProtocolConfig
    public let httpClient: any HTTPClient

    public init(config: ShareCloudProtocolConfig, httpClient: any HTTPClient) {
        self.config = config
        self.httpClient = httpClient
    }

    // MARK: Request + response envelope

    func makeRequest(
        path: String,
        method: String = "GET",
        extraQuery: [String: String] = [:],
        headers: [String: String] = [:],
        body: Data? = nil,
        cookie: String? = nil
    ) throws -> URLRequest {
        var query = config.defaultQuery()
        for (key, value) in extraQuery { query[key] = value }
        let items = query.sorted(by: { $0.key < $1.key }).map { ($0.key, $0.value) }
        guard let finalURL = QueryEncoding.url(base: config.baseURL.appendingPathComponent(path), items: items) else {
            throw ShareCloudCoreError.invalidResponse("无法构造\(config.shortProviderName)请求地址")
        }
        var request = URLRequest(url: finalURL)
        request.httpMethod = method
        request.timeoutInterval = config.timeout
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.setValue(config.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue(config.origin, forHTTPHeaderField: "Origin")
        request.setValue(config.referer, forHTTPHeaderField: "Referer")
        request.setValue("application/json, text/plain, */*", forHTTPHeaderField: "Accept")
        request.setValue("zh-CN,zh;q=0.9", forHTTPHeaderField: "Accept-Language")
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let cookie, !cookie.isEmpty {
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
        }
        for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
        }
        request.httpBody = body
        return request
    }

    private static func intValue(_ value: Any?) -> Int? {
        if let number = value as? NSNumber { return number.intValue }
        if let int = value as? Int { return int }
        if let string = value as? String { return Int(string) }
        return nil
    }

    private func sendJSON(_ request: URLRequest) async throws -> [String: Any] {
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await httpClient.send(request)
        } catch let error as ShareCloudCoreError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as CMSError {
            if case .network(let detail) = error { throw ShareCloudCoreError.network(detail) }
            if case .httpStatus(let code) = error { throw ShareCloudCoreError.httpStatus(code) }
            throw ShareCloudCoreError.network(error.localizedDescription)
        } catch {
            throw ShareCloudCoreError.network(error.localizedDescription)
        }

        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let httpStatus = response.statusCode
        let apiStatus = Self.intValue(object?["status"])
        let code = Self.intValue(object?["code"])
        let message = (object?["message"] as? String)
            ?? (object?["msg"] as? String)
        let hasSignal = apiStatus != nil || code != nil || message != nil

        if httpStatus == 401 || httpStatus == 403 || apiStatus == 401 || apiStatus == 403 {
            throw ShareCloudCoreError.notAuthenticated
        }
        if httpStatus == 429 || apiStatus == 429 || (message?.lowercased().contains("too many requests") ?? false) {
            throw ShareCloudCoreError.rateLimited
        }
        let okHTTP = (200..<300).contains(httpStatus)
        let okAPI = (apiStatus == nil || apiStatus == 200) && (code == nil || code == 0)
        if !okHTTP || !okAPI {
            if let object, hasSignal {
                throw ShareCloudCoreError.apiError(
                    httpStatus: httpStatus,
                    apiStatus: apiStatus,
                    code: code,
                    message: message ?? "未知错误"
                )
            }
            if let object, !object.isEmpty {
                throw ShareCloudCoreError.apiError(
                    httpStatus: httpStatus,
                    apiStatus: apiStatus,
                    code: code,
                    message: message ?? "未知错误"
                )
            }
            throw ShareCloudCoreError.httpStatus(httpStatus)
        }
        guard let object else {
            throw ShareCloudCoreError.invalidResponse("响应不是有效的 JSON 对象（HTTP \(httpStatus)）")
        }
        return object
    }

    // MARK: Public share calls

    public func getShareToken(shareID: String, passcode: String = "") async throws -> ShareCloudToken {
        var body: [String: Any] = [
            "pwd_id": shareID,
            "passcode": passcode
        ]
        if config.supportVisitLimitPrivateShare {
            body["support_visit_limit_private_share"] = true
        }
        let request = try makeRequest(
            path: "share/sharepage/token",
            method: "POST",
            body: try JSONSerialization.data(withJSONObject: body)
        )
        let object = try await sendJSON(request)
        guard let data = object["data"] as? [String: Any],
              let stoken = data["stoken"] as? String, !stoken.isEmpty else {
            throw ShareCloudCoreError.invalidResponse("分享 token 响应缺少 data.stoken")
        }
        let title = (data["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return ShareCloudToken(
            stoken: stoken,
            title: title.isEmpty ? shareID : title,
            shareID: shareID
        )
    }

    public func shareDetailPage(
        shareID: String,
        stoken: String,
        pdirFID: String,
        page: Int
    ) async throws -> (items: [ShareCloudFileRecord], total: Int?) {
        let extra: [String: String] = [
            "pwd_id": shareID,
            "stoken": stoken,
            "pdir_fid": pdirFID,
            "force": "0",
            "_page": String(page),
            "_size": String(config.pageSize),
            "_fetch_banner": "1",
            "_fetch_share": "1",
            "_fetch_total": "1",
            "_sort": config.sort
        ]
        let request = try makeRequest(
            path: "share/sharepage/detail",
            extraQuery: extra
        )
        let object = try await sendJSON(request)
        guard let data = object["data"] as? [String: Any] else {
            return ([], nil)
        }
        let rawList = (data["list"] as? [[String: Any]]) ?? []
        var files: [ShareCloudFileRecord] = []
        for item in rawList {
            guard let fid = item["fid"] as? String, !fid.isEmpty else { continue }
            let name = (item["file_name"] as? String) ?? (item["share_fid_token"] as? String) ?? "未命名"
            let isDir = (item["dir"] as? Bool) ?? false
            let size = (item["size"] as? NSNumber)?.int64Value ?? 0
            let format = (item["format_type"] as? String) ?? ""
            let token = (item["share_fid_token"] as? String) ?? ""
            let category = (item["category"] as? NSNumber)?.intValue
            files.append(ShareCloudFileRecord(
                fid: fid,
                fileName: name,
                isDirectory: isDir,
                size: size,
                formatType: format,
                parentFID: pdirFID,
                relativePath: name,
                shareFidToken: token,
                category: category
            ))
        }
        let metadata = object["metadata"] as? [String: Any]
        let dataMeta = data["metadata"] as? [String: Any]
        let total = (metadata?["_total"] as? NSNumber)?.intValue
            ?? (dataMeta?["_total"] as? NSNumber)?.intValue
            ?? (data["total"] as? NSNumber)?.intValue
        return (files, total)
    }

    public func listShareFiles(
        shareID: String,
        passcode: String = "",
        maxDepth: Int = 6,
        maxFolders: Int = 60,
        maxFiles: Int = 1600,
        maxPagesPerFolder: Int = 20
    ) async throws -> ShareCloudListingResult {
        let token = try await getShareToken(shareID: shareID, passcode: passcode)
        var all: [ShareCloudFileRecord] = []
        var skippedDirs = 0
        var visitedDirs = Set<String>()
        var folderCount = 0

        func visit(fid: String, prefix: String, depth: Int) async throws {
            if depth > maxDepth { skippedDirs += 1; return }
            if !visitedDirs.insert(fid).inserted { return }
            var page = 1
            var total: Int?
            repeat {
                let result = try await shareDetailPage(
                    shareID: shareID,
                    stoken: token.stoken,
                    pdirFID: fid,
                    page: page
                )
                total = result.total
                for item in result.items {
                    let path = prefix.isEmpty ? item.fileName : "\(prefix)/\(item.fileName)"
                    let normalized = ShareCloudFileRecord(
                        fid: item.fid,
                        fileName: item.fileName,
                        isDirectory: item.isDirectory,
                        size: item.size,
                        formatType: item.formatType,
                        parentFID: fid,
                        relativePath: path,
                        shareFidToken: item.shareFidToken,
                        category: item.category
                    )
                    if item.isDirectory {
                        folderCount += 1
                        if folderCount <= maxFolders && all.count <= maxFiles {
                            try await visit(fid: item.fid, prefix: path, depth: depth + 1)
                        } else {
                            skippedDirs += 1
                        }
                    } else if normalized.isVideo {
                        all.append(normalized)
                    }
                }
                if let total, page * config.pageSize < total, page < maxPagesPerFolder {
                    page += 1
                } else {
                    break
                }
            } while true
        }

        try await visit(fid: "0", prefix: "", depth: 0)
        let sorted = all.sorted { lhs, rhs in
            let byName = lhs.fileName.localizedStandardCompare(rhs.fileName)
            if byName == .orderedSame {
                return lhs.relativePath.localizedStandardCompare(rhs.relativePath) == .orderedAscending
            }
            return byName == .orderedAscending
        }
        if sorted.isEmpty {
            throw ShareCloudCoreError.emptyShare(
                "该\(config.shortProviderName)分享中没有可识别的视频文件（可能为空、失效或无播放权限）"
            )
        }
        return ShareCloudListingResult(
            token: token,
            files: sorted,
            skippedDirectoryCount: skippedDirs
        )
    }

    public func freshShareFileToken(
        shareID: String,
        stoken: String,
        fid: String,
        pdirFID: String?,
        maxPages: Int = 20
    ) async throws -> String {
        let parent = (pdirFID?.isEmpty == false) ? pdirFID! : "0"
        var page = 1
        repeat {
            let result = try await shareDetailPage(
                shareID: shareID,
                stoken: stoken,
                pdirFID: parent,
                page: page
            )
            if let match = result.items.first(where: { $0.fid == fid }) {
                guard !match.shareFidToken.isEmpty else {
                    throw ShareCloudCoreError.invalidResponse("该分享文件缺少访问令牌")
                }
                return match.shareFidToken
            }
            if let total = result.total, page * config.pageSize < total, page < maxPages {
                page += 1
            } else {
                break
            }
        } while true
        throw ShareCloudCoreError.invalidResponse("当前分享目录中未找到目标文件，分享可能已变更")
    }

    public func videoPreview(
        shareID: String,
        stoken: String,
        fid: String,
        fidToken: String,
        pdirFID: String? = nil,
        passcode: String = "",
        cookie: String? = nil,
        headers: [String: String] = [:]
    ) async throws -> ShareCloudPreview {
        var extra: [String: String] = [
            "pwd_id": shareID,
            "stoken": stoken,
            "fid": fid,
            "fid_token": fidToken
        ]
        if let pdirFID, !pdirFID.isEmpty { extra["pdir_fid"] = pdirFID }
        if !passcode.isEmpty { extra["passcode"] = passcode }
        let request = try makeRequest(
            path: "share/sharepage/video_preview",
            extraQuery: extra,
            headers: headers,
            cookie: cookie
        )
        let object = try await sendJSON(request)
        guard let data = object["data"] as? [String: Any] else {
            throw ShareCloudCoreError.invalidResponse("视频预览响应缺少 data")
        }
        if let accessable = data["accessable"] as? Bool, accessable == false {
            throw ShareCloudCoreError.apiError(
                httpStatus: 200,
                apiStatus: 200,
                code: nil,
                message: "该分享视频当前不可访问或需要登录"
            )
        }
        let playInfo = data["play_info"] as? [String: Any] ?? [:]
        let urlString = (playInfo["url"] as? String) ?? ""
        guard let url = URL(string: urlString),
              url.scheme?.lowercased().hasPrefix("http") == true else {
            let message = (data["right"] as? String) ?? (data["trans_status"] as? String) ?? "未返回播放地址"
            throw ShareCloudCoreError.apiError(
                httpStatus: 200,
                apiStatus: 200,
                code: nil,
                message: "没有可用的播放地址（\(message)）"
            )
        }
        let resolution = (playInfo["resoultion"] as? String) ?? (playInfo["resolution"] as? String)
        let duration = (playInfo["duration"] as? NSNumber)?.doubleValue
        let size = (playInfo["size"] as? NSNumber)?.int64Value
        return ShareCloudPreview(
            url: url,
            format: (playInfo["format"] as? String) ?? "",
            resolution: resolution,
            width: (playInfo["width"] as? NSNumber)?.intValue,
            height: (playInfo["height"] as? NSNumber)?.intValue,
            duration: duration,
            size: size,
            codec: playInfo["codec"] as? String,
            right: data["right"] as? String,
            transcodingStatus: data["trans_status"] as? String
        )
    }
}
