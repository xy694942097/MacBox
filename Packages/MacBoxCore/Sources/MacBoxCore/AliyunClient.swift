import Foundation

// MARK: - Models

public struct AliyunShareToken: Equatable, Sendable, CustomStringConvertible {
    let shareToken: String
    public let expireTime: Date?
    public let expiresIn: Int?

    public var description: String {
        "AliyunShareToken(shareToken: redacted, expiresIn: \(expiresIn ?? 0))"
    }
}

public struct AliyunShareFile: Equatable, Sendable {
    public let fileID: String
    public let driveID: String
    public let parentFileID: String?
    public let name: String
    public let type: String
    public let size: Int64?
    public let relativePath: String

    public var isFolder: Bool { type.lowercased() == "folder" }

    init(
        fileID: String,
        driveID: String,
        parentFileID: String?,
        name: String,
        type: String,
        size: Int64?,
        relativePath: String? = nil
    ) {
        self.fileID = fileID
        self.driveID = driveID
        self.parentFileID = parentFileID
        self.name = name
        self.type = type
        self.size = size
        self.relativePath = relativePath ?? name
    }

    func withRelativePath(_ path: String) -> AliyunShareFile {
        AliyunShareFile(
            fileID: fileID,
            driveID: driveID,
            parentFileID: parentFileID,
            name: name,
            type: type,
            size: size,
            relativePath: path
        )
    }
}

public struct AliyunPlaybackInfo: Equatable, Sendable, CustomStringConvertible {
    public let url: URL
    public let templateID: String
    public let width: Int?
    public let height: Int?
    public let duration: Double?

    public var qualityLabel: String {
        var parts: [String] = []
        let label = Self.prettyTemplate(templateID)
        if !label.isEmpty { parts.append(label) }
        if let width, let height, width > 0, height > 0 {
            parts.append("\(width)×\(height)")
        }
        let ext = url.pathExtension.lowercased()
        if ext == "m3u8" { parts.append("HLS") }
        else if ext == "mp4" { parts.append("MP4") }
        return parts.joined(separator: " · ")
    }

    public var description: String {
        "AliyunPlaybackInfo(template: \(templateID), quality: \(qualityLabel), url: redacted)"
    }

    static func prettyTemplate(_ raw: String) -> String {
        switch raw.uppercased() {
        case "UHD", "4K": return "4K"
        case "QHD", "2K": return "2K"
        case "FHD", "1080P": return "1080P"
        case "HD", "720P": return "720P"
        case "SD", "480P": return "480P"
        case "LD": return "流畅"
        case "": return ""
        default: return raw.uppercased()
        }
    }
}

public enum AliyunError: Error, LocalizedError, Equatable, Sendable {
    case network(String)
    case httpStatus(Int)
    case invalidResponse(String)
    case apiError(code: String, message: String)
    case shareUnavailable(String)
    case rateLimited
    case emptyShare(String)

    public var errorDescription: String? {
        switch self {
        case .network(let detail):
            return "阿里云盘请求失败：\(detail)"
        case .httpStatus(let code):
            if code == 429 { return "阿里云盘请求过于频繁，请稍后重试" }
            return "阿里云盘服务返回 HTTP \(code)"
        case .invalidResponse(let detail):
            return "阿里云盘响应无法识别：\(detail)"
        case .apiError(let code, let message):
            if code == "ShareLinkTokenInvalid" {
                return "阿里云盘分享令牌已失效，请重试"
            }
            if code == "AccessTokenInvalid" {
                return "阿里云盘分享当前需要登录授权后访问"
            }
            return "阿里云盘接口返回错误：\(message)（\(code)）"
        case .shareUnavailable(let message):
            return message
        case .rateLimited:
            return "阿里云盘请求过于频繁，请稍后重试"
        case .emptyShare(let message):
            return message
        }
    }
}

// MARK: - Public share protocol

/// Implements the public-share protocol used by the official Aliyun Drive web
/// share page (observed in `aliyun-drive/6.2.3-share/share/bundle.js`) and
/// Alist's open-source `aliyundrive_share` driver:
/// - `/v2/share_link/get_share_token`
/// - `/adrive/v3/file/list` with `x-share-token`
/// - `/adrive/v2/file/get_video_preview_play_info_by_share` with
///   `category: quick_video`, `get_preview_url: true` -> `preview_url`
/// No account credentials are required for public shares. When a share itself
/// requires the owner's account or transcoding has not finished, callers get
/// an explicit error instead of a bypass.
public struct AliyunClient: Sendable {
    public static let apiBase = URL(string: "https://api.alipan.com")!
    static let canaryHeader = "client=web,app=share,version=v2.3.1"
    static let browserUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36"

    public let httpClient: any HTTPClient

    public init(httpClient: (any HTTPClient)? = nil) {
        self.httpClient = httpClient ?? URLSessionHTTPClient()
    }

    /// Exchange a share id (and optional passcode) for the short-lived share
    /// token required by file-list and video-preview calls.
    public func getShareToken(shareID: String, passcode: String = "") async throws -> AliyunShareToken {
        let id = shareID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else {
            throw AliyunError.invalidResponse("阿里云盘分享链接缺少分享 ID")
        }
        var body: [String: Any] = ["share_id": id]
        if !passcode.isEmpty { body["share_pwd"] = passcode }
        let request = try Self.makeRequest(
            path: "/v2/share_link/get_share_token",
            body: body
        )
        let object = try await sendJSON(request, failureContext: "获取阿里云盘分享令牌")
        guard let token = object["share_token"] as? String, !token.isEmpty else {
            throw AliyunError.invalidResponse("分享令牌响应缺少 share_token")
        }
        let expiresIn = Self.intValue(object["expires_in"])
        let expireTime = (object["expire_time"] as? String).flatMap(Self.parseDate)
        return AliyunShareToken(shareToken: token, expireTime: expireTime, expiresIn: expiresIn)
    }

    /// List one folder page-set of a share. Follows `next_marker` until the
    /// folder is exhausted (bounded by `maxPages`).
    public func listShareFiles(
        shareID: String,
        shareToken: String,
        parentFileID: String = "root",
        limit: Int = 200,
        maxPages: Int = 50
    ) async throws -> [AliyunShareFile] {
        guard !shareToken.isEmpty, !shareID.isEmpty else {
            throw AliyunError.invalidResponse("缺少阿里云盘分享标识")
        }
        var all: [AliyunShareFile] = []
        var marker = ""
        var page = 0
        repeat {
            page += 1
            let body: [String: Any] = [
                "share_id": shareID,
                "parent_file_id": parentFileID,
                "limit": max(1, min(limit, 200)),
                "order_by": "name",
                "order_direction": "ASC",
                "marker": marker,
                "image_thumbnail_process": "image/resize,w_160/format,jpeg",
                "image_url_process": "image/resize,w_1920/format,jpeg",
                "video_thumbnail_process": "video/snapshot,t_1000,f_jpg,ar_auto,w_300"
            ]
            let request = try Self.makeRequest(
                path: "/adrive/v3/file/list",
                body: body,
                shareToken: shareToken
            )
            let object = try await sendJSON(request, failureContext: "列出阿里云盘分享目录")
            let items = (object["items"] as? [[String: Any]]) ?? []
            for item in items {
                guard let fileID = item["file_id"] as? String, !fileID.isEmpty,
                      let name = item["name"] as? String else { continue }
                let driveID = (item["drive_id"] as? String) ?? ""
                all.append(AliyunShareFile(
                    fileID: fileID,
                    driveID: driveID,
                    parentFileID: item["parent_file_id"] as? String,
                    name: name,
                    type: (item["type"] as? String) ?? "file",
                    size: (item["size"] as? NSNumber)?.int64Value
                ))
            }
            marker = (object["next_marker"] as? String) ?? ""
        } while !marker.isEmpty && page < maxPages
        return all
    }

    /// Recursively list a share and return files with their relative folder
    /// paths. Skips empty/corrupt folders and guards against cycles.
    public func listShareFilesRecursive(
        shareID: String,
        shareToken: String,
        maxDepth: Int = 8,
        maxFolders: Int = 80
    ) async throws -> [AliyunShareFile] {
        var files: [AliyunShareFile] = []
        var queue: [(id: String, prefix: String, depth: Int)] = [("root", "", 0)]
        var visited = Set<String>()
        var folderCount = 0
        while !queue.isEmpty {
            let current = queue.removeFirst()
            guard current.depth <= maxDepth, visited.insert(current.id).inserted else { continue }
            if current.id != "root" {
                folderCount += 1
                if folderCount > maxFolders { break }
            }
            let items = try await listShareFiles(
                shareID: shareID,
                shareToken: shareToken,
                parentFileID: current.id
            )
            let sorted = items.sorted {
                $0.name.localizedStandardCompare($1.name) == .orderedAscending
            }
            for item in sorted {
                let path = current.prefix.isEmpty ? item.name : "\(current.prefix)/\(item.name)"
                if item.isFolder {
                    queue.append((item.fileID, path, current.depth + 1))
                } else {
                    files.append(item.withRelativePath(path))
                }
            }
        }
        return files
    }

    /// Ask the official share preview endpoint for a playable URL. The web
    /// player requests `category: quick_video` with `get_preview_url: true`,
    /// which yields `preview_url` on the returned task entries.
    public func videoPreview(
        shareID: String,
        driveID: String,
        fileID: String,
        shareToken: String
    ) async throws -> AliyunPlaybackInfo {
        guard !shareID.isEmpty, !fileID.isEmpty, !shareToken.isEmpty else {
            throw AliyunError.invalidResponse("缺少阿里云盘播放所需信息")
        }
        let body: [String: Any] = [
            "share_id": shareID,
            "drive_id": driveID,
            "file_id": fileID,
            "category": "quick_video",
            "template_id": "",
            "get_preview_url": true,
            "get_subtitle_info": true
        ]
        let request = try Self.makeRequest(
            path: "/adrive/v2/file/get_video_preview_play_info_by_share",
            body: body,
            shareToken: shareToken
        )
        let object = try await sendJSON(request, failureContext: "获取阿里云盘视频播放地址")
        let info = (object["video_preview_play_info"] as? [String: Any]) ?? [:]
        let meta = (info["meta"] as? [String: Any]) ?? [:]
        let duration = (meta["duration"] as? NSNumber)?.doubleValue
        let quick = (info["quick_video_list"] as? [[String: Any]]) ?? []
        let live = (info["live_transcoding_task_list"] as? [[String: Any]]) ?? []
        let tasks = !quick.isEmpty ? quick : live
        var best: (score: Int, info: AliyunPlaybackInfo)?
        for task in tasks {
            let status = ((task["status"] as? String) ?? "").lowercased()
            if status == "failed" { continue }
            let urlString = ((task["url"] as? String).flatMap { $0.isEmpty ? nil : $0 })
                ?? ((task["preview_url"] as? String).flatMap { $0.isEmpty ? nil : $0 })
                ?? ""
            guard let url = URL(string: urlString),
                  url.scheme?.lowercased().hasPrefix("http") == true else {
                continue
            }
            let templateID = (task["template_id"] as? String) ?? ""
            let width = Self.intValue(task["template_width"])
            let height = Self.intValue(task["template_height"])
            let pixels = (width ?? 0) * (height ?? 0)
            let score = pixels > 0 ? pixels : Self.templatePriority(templateID)
            let info = AliyunPlaybackInfo(
                url: url,
                templateID: templateID,
                width: width,
                height: height,
                duration: duration
            )
            if best == nil || score > best!.score {
                best = (score, info)
            }
        }
        guard let result = best?.info else {
            if !tasks.isEmpty {
                throw AliyunError.invalidResponse("阿里云盘视频正在转码或暂未返回可播放地址，请稍后重试")
            }
            throw AliyunError.invalidResponse("阿里云盘分享未返回视频播放信息")
        }
        return result
    }

    // MARK: Request plumbing

    private static func makeRequest(
        path: String,
        body: [String: Any],
        shareToken: String? = nil
    ) throws -> URLRequest {
        let url = apiBase.appendingPathComponent(path.trimmingCharacters(in: CharacterSet(charactersIn: "/")))
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 25
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json, text/plain, */*", forHTTPHeaderField: "Accept")
        request.setValue("zh-CN,zh;q=0.9", forHTTPHeaderField: "Accept-Language")
        request.setValue(browserUA, forHTTPHeaderField: "User-Agent")
        request.setValue("https://www.alipan.com", forHTTPHeaderField: "Origin")
        request.setValue("https://www.alipan.com/", forHTTPHeaderField: "Referer")
        request.setValue(canaryHeader, forHTTPHeaderField: "X-Canary")
        if let shareToken, !shareToken.isEmpty {
            request.setValue(shareToken, forHTTPHeaderField: "x-share-token")
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    private func sendJSON(_ request: URLRequest, failureContext: String) async throws -> [String: Any] {
        let data: Data
        let response: HTTPURLResponse
        do {
            (data, response) = try await httpClient.send(request)
        } catch let error as AliyunError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as CMSError {
            throw AliyunError.network(error.localizedDescription)
        } catch let error as URLError {
            throw AliyunError.network("\(failureContext)：\(URLSessionHTTPClient.describe(error))")
        } catch {
            throw AliyunError.network("\(failureContext)：\(error.localizedDescription)")
        }
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if let object,
           let code = object["code"] as? String, !code.isEmpty {
            let message = (object["message"] as? String) ?? ""
            throw Self.mapAPIError(code: code, message: message, httpStatus: response.statusCode)
        }
        if response.statusCode == 429 {
            throw AliyunError.rateLimited
        }
        if let object,
           let message = object["message"] as? String,
           message.localizedCaseInsensitiveContains("TooManyRequests") {
            throw AliyunError.rateLimited
        }
        guard (200..<300).contains(response.statusCode) else {
            throw AliyunError.httpStatus(response.statusCode)
        }
        guard let object else {
            throw AliyunError.invalidResponse("\(failureContext)响应不是 JSON")
        }
        return object
    }

    static func mapAPIError(code: String, message: String, httpStatus: Int? = nil) -> AliyunError {
        let lowered = message.lowercased()
        if httpStatus == 429 || code == "TooManyRequests" || lowered.contains("toomanyrequests") || code == "BlockException" {
            return .rateLimited
        }
        switch code {
        case "ShareLink.Cancelled":
            return .shareUnavailable("阿里云盘分享已被分享者取消")
        case "ShareLink.Forbidden":
            return .shareUnavailable("阿里云盘分享被禁止访问或已失效")
        case "NotFound.ShareLink":
            return .shareUnavailable("阿里云盘分享不存在或已失效")
        case "ShareLinkTokenInvalid":
            return .apiError(code: code, message: "分享令牌已失效")
        case "SharePwdInvalid", "InvalidParameter.SharePwd", "ShareLink.PasswordError":
            return .apiError(code: code, message: "阿里云盘分享提取码错误")
        default:
            if lowered.contains("password") || lowered.contains("share_pwd") {
                return .apiError(code: code, message: "阿里云盘分享提取码错误")
            }
            return .apiError(code: code, message: message.isEmpty ? "未知错误" : message)
        }
    }

    private static func templatePriority(_ raw: String) -> Int {
        switch raw.uppercased() {
        case "UHD", "4K": return 6
        case "QHD", "2K": return 5
        case "FHD", "1080P": return 4
        case "HD", "720P": return 3
        case "SD", "480P": return 2
        case "LD": return 1
        default: return 0
        }
    }

    private static func intValue(_ value: Any?) -> Int? {
        if let number = value as? NSNumber { return number.intValue }
        if let int = value as? Int { return int }
        if let string = value as? String { return Int(string) }
        return nil
    }

    private static func parseDate(_ raw: String) -> Date? {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = iso.date(from: raw) { return date }
        iso.formatOptions = [.withInternetDateTime]
        return iso.date(from: raw)
    }
}

// MARK: - Unified cloud-drive provider

extension AliyunClient: CloudDriveShareProvider {
    public var providerKind: CloudDriveProviderKind { .aliyun }

    public func loadShareListing(shareID: String, passcode: String) async throws -> CloudDriveShareListing {
        let token = try await getShareToken(shareID: shareID, passcode: passcode)
        let files = try await listShareFilesRecursive(
            shareID: shareID,
            shareToken: token.shareToken
        )
        let videos = files.compactMap { file -> CloudDriveShareFile? in
            guard !file.isFolder else { return nil }
            let isVideo = CloudDriveVideoExtensions.isVideo(
                fileName: file.name,
                formatType: "",
                category: nil
            )
            guard isVideo else { return nil }
            return CloudDriveShareFile(
                provider: .aliyun,
                fileID: file.fileID,
                fileName: file.name,
                isDirectory: false,
                isVideo: true,
                size: file.size,
                relativePath: file.relativePath,
                parentID: file.parentFileID,
                driveID: file.driveID
            )
        }
        return CloudDriveShareListing(
            provider: .aliyun,
            shareID: shareID,
            title: shareID,
            files: videos,
            skippedDirectoryCount: 0
        )
    }

    public func playbackInfo(
        for file: CloudDriveShareFile,
        shareID: String,
        passcode: String,
        options: CloudDrivePlaybackOptions
    ) async throws -> CloudDrivePlaybackInfo {
        guard file.provider == .aliyun else {
            throw AliyunError.invalidResponse("选集不属于阿里云盘")
        }
        guard let driveID = file.driveID, !driveID.isEmpty else {
            throw AliyunError.invalidResponse("阿里云盘选集缺少 drive 标识")
        }
        let token = try await getShareToken(shareID: shareID, passcode: passcode)
        let preview = try await videoPreview(
            shareID: shareID,
            driveID: driveID,
            fileID: file.fileID,
            shareToken: token.shareToken
        )
        return CloudDrivePlaybackInfo(
            provider: .aliyun,
            url: preview.url,
            format: preview.url.pathExtension.lowercased(),
            qualityLabel: preview.qualityLabel,
            resolution: preview.templateID,
            width: preview.width,
            height: preview.height,
            duration: preview.duration
        )
    }
}
