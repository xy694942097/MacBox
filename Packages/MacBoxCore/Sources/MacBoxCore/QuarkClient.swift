import Foundation
#if canImport(Security)
import Security
#endif

// MARK: - Errors and models

/// Percent-encodes query values strictly (RFC 3986 unreserved). URLComponents
/// leaves `+`, `/` and `=` untouched in query values, which Quark's gateway
/// treats as a malformed token.
enum QueryEncoding {
    static func value(_ raw: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        return raw.addingPercentEncoding(withAllowedCharacters: allowed) ?? raw
    }

    static func query(_ items: [(String, String)]) -> String {
        items.map { "\(value($0.0))=\(value($0.1))" }.joined(separator: "&")
    }

    static func url(base: URL, items: [(String, String)]) -> URL? {
        guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        components.percentEncodedQuery = query(items)
        return components.url
    }
}


public enum QuarkError: Error, LocalizedError, Equatable, Sendable {
    case network(String)
    case httpStatus(Int)
    case notAuthenticated
    case invalidResponse(String)
    case apiError(code: Int?, message: String)
    case expiredOrCancelled(String)
    case emptyShare(String)

    public var errorDescription: String? {
        switch self {
        case .network(let detail): return "夸克请求失败：\(detail)"
        case .httpStatus(let code): return "夸克服务返回 HTTP \(code)"
        case .notAuthenticated: return "需要登录夸克网盘才能获取该播放地址，请扫码登录后重试"
        case .invalidResponse(let detail): return "夸克响应无法识别：\(detail)"
        case .apiError(_, let message): return "夸克接口返回错误：\(message)"
        case .expiredOrCancelled(let message): return message
        case .emptyShare(let message): return message
        }
    }
}

public struct QuarkShareInfo: Equatable, Sendable {
    let stoken: String
    public let title: String
    public let shareID: String

    public var description: String { "QuarkShareInfo(shareID: \(shareID), title: \(title), stoken: redacted)" }
}

public struct QuarkShareFile: Equatable, Sendable, Identifiable {
    public let fid: String
    public let fileName: String
    public let isDirectory: Bool
    public let size: Int64
    public let formatType: String
    public let parentFID: String
    public let relativePath: String
    let shareFidToken: String
    let category: Int?

    public var id: String { fid }

    public var isVideo: Bool {
        if isDirectory { return false }
        if (category ?? 0) == 1 { return true }
        if formatType.lowercased().hasPrefix("video/") { return true }
        let ext = (fileName as NSString).pathExtension.lowercased()
        return Self.videoExtensions.contains(ext)
    }

    static let videoExtensions: Set<String> = [
        "mp4", "mkv", "mov", "m4v", "avi", "flv", "ts", "m2ts", "webm", "wmv", "rmvb", "rm", "mpg", "mpeg", "3gp"
    ]
}

public struct QuarkShareListing: Equatable, Sendable {
    public let info: QuarkShareInfo
    public let files: [QuarkShareFile]
    public let skippedDirectoryCount: Int
}

public struct QuarkRecycleRecord: Equatable, Sendable {
    public let recordID: String
    public let fid: String
    public let fileName: String?
}

public struct QuarkSaveTaskState: Equatable, Sendable {
    public let taskID: String
    public let status: Int?
    public let finished: Bool
    public let savedFIDs: [String]
    public let message: String?
}

public struct QuarkPlaybackInfo: Equatable, Sendable {
    public let url: URL
    public let format: String
    public let width: Int?
    public let height: Int?
    public let resolution: String?
    public let duration: Double?
    public let size: Int64?
    public let codec: String?
    public let right: String?
    public let transcodingStatus: String?

    public var qualityLabel: String {
        CloudDriveQualityLabel.make(
            resolution: resolution,
            width: width,
            height: height,
            codec: codec,
            format: format,
            url: url
        )
    }
}

public struct QuarkCredentials: Equatable, Sendable, CustomStringConvertible {
    let cookie: String
    public let savedAt: Date

    init(cookie: String, savedAt: Date = Date()) {
        self.cookie = cookie
        self.savedAt = savedAt
    }

    public var description: String { "QuarkCredentials(savedAt: \(savedAt), cookie: redacted)" }
}

// MARK: - Credential store

public protocol QuarkCredentialStore: Sendable {
    func loadCookieData() throws -> Data?
    func saveCookieData(_ data: Data) throws
    func clearCookieData() throws
}

public final class InMemoryQuarkCredentialStore: QuarkCredentialStore, @unchecked Sendable {
    private let lock = NSLock()
    private var data: Data?

    public init(data: Data? = nil) { self.data = data }

    public func loadCookieData() throws -> Data? {
        lock.lock(); defer { lock.unlock() }
        return data
    }

    public func saveCookieData(_ data: Data) throws {
        lock.lock(); defer { lock.unlock() }
        self.data = data
    }

    public func clearCookieData() throws {
        lock.lock(); defer { lock.unlock() }
        data = nil
    }
}

public struct KeychainQuarkCredentialStore: QuarkCredentialStore, @unchecked Sendable {
    public let service: String
    public let account: String

    public init(service: String = "dev.macbox.prototype.quark", account: String = "session") {
        self.service = service
        self.account = account
    }

    private func baseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    public func loadCookieData() throws -> Data? {
        #if canImport(Security)
        var query = baseQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else {
            throw QuarkError.invalidResponse("读取本机钥匙串失败（状态 \(status)）")
        }
        return result as? Data
        #else
        return nil
        #endif
    }

    public func saveCookieData(_ data: Data) throws {
        #if canImport(Security)
        let query = baseQuery()
        let attributes: [String: Any] = [kSecValueData as String: data]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess { return }
        if updateStatus != errSecItemNotFound {
            throw QuarkError.invalidResponse("更新本机钥匙串失败（状态 \(updateStatus)）")
        }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let addStatus = SecItemAdd(item as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw QuarkError.invalidResponse("写入本机钥匙串失败（状态 \(addStatus)）")
        }
        #endif
    }

    public func clearCookieData() throws {
        #if canImport(Security)
        let status = SecItemDelete(baseQuery() as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { return }
        throw QuarkError.invalidResponse("清除本机钥匙串失败（状态 \(status)）")
        #endif
    }
}

// MARK: - Public Quark cloud drive / share client

public struct QuarkClient: Sendable {
    public let httpClient: any HTTPClient
    public let shareBaseURL = URL(string: "https://drive.quark.cn/1/clouddrive")!
    public let downloadBaseURL = URL(string: "https://drive-pc.quark.cn/1/clouddrive")!

    static let userAgent = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.71 Safari/537.36 Core/1.94.225.400 QQBrowser/12.2.5544.400"
    static let desktopUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch"

    public init(httpClient: any HTTPClient = URLSessionHTTPClient()) {
        self.httpClient = httpClient
    }

    // MARK: Request helpers

    static func defaultQuery(extra: [String: String] = [:]) -> [String: String] {
        var query = [
            "pr": "ucpro",
            "fr": "pc",
            "uc_param_str": "",
            "__t": String(Int(Date().timeIntervalSince1970 * 1000)),
            "__dt": "1000"
        ]
        for (key, value) in extra { query[key] = value }
        return query
    }

    static func makeRequest(
        url: URL,
        method: String = "GET",
        query: [String: String] = [:],
        headers: [String: String] = [:],
        body: Data? = nil,
        cookie: String? = nil,
        timeout: TimeInterval = 25
    ) throws -> URLRequest {
        let items = query.isEmpty
            ? []
            : query.sorted(by: { $0.key < $1.key }).map { ($0.key, $0.value) }
        guard let finalURL = QueryEncoding.url(base: url, items: items) else {
            throw QuarkError.invalidResponse("无法构造夸克请求地址")
        }
        var request = URLRequest(url: finalURL)
        request.httpMethod = method
        request.timeoutInterval = timeout
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("https://pan.quark.cn", forHTTPHeaderField: "Origin")
        request.setValue("https://pan.quark.cn/", forHTTPHeaderField: "Referer")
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

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let result = try await httpClient.send(request)
            guard (200..<300).contains(result.1.statusCode) else {
                throw QuarkError.httpStatus(result.1.statusCode)
            }
            return result
        } catch let error as QuarkError {
            throw error
        } catch let error as CMSError {
            if case .network(let detail) = error { throw QuarkError.network(detail) }
            if case .httpStatus(let code) = error { throw QuarkError.httpStatus(code) }
            throw QuarkError.network(error.localizedDescription)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw QuarkError.network(error.localizedDescription)
        }
    }

    func sendJSON(_ request: URLRequest) async throws -> [String: Any] {
        let (data, response) = try await send(request)
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw QuarkError.invalidResponse("响应不是有效的 JSON 对象（HTTP \(response.statusCode)）")
        }
        let status = (object["status"] as? NSNumber)?.intValue ?? (object["status"] as? Int)
        let code = (object["code"] as? NSNumber)?.intValue ?? (object["code"] as? Int)
        let message = (object["message"] as? String) ?? (object["msg"] as? String) ?? "未知错误"
        if let status, status != 200 {
            if status == 401 || status == 403 {
                throw QuarkError.notAuthenticated
            }
            throw QuarkError.apiError(code: code, message: message)
        }
        if let code, code != 0 {
            throw QuarkError.apiError(code: code, message: message)
        }
        return object
    }

    // MARK: Public share APIs

    private var shareCore: ShareCloudProtocolCore {
        ShareCloudProtocolCore(config: .quark, httpClient: httpClient)
    }

    static func mapShareCoreError(_ error: Error) -> Error {
        if error is CancellationError { return error }
        guard let core = error as? ShareCloudCoreError else { return error }
        switch core {
        case .network(let detail):
            return QuarkError.network(detail)
        case .httpStatus(let code):
            return QuarkError.httpStatus(code)
        case .notAuthenticated:
            return QuarkError.notAuthenticated
        case .rateLimited:
            return QuarkError.httpStatus(429)
        case .invalidResponse(let detail):
            return QuarkError.invalidResponse(detail)
        case .emptyShare(let message):
            return QuarkError.emptyShare(message)
        case .apiError(let httpStatus, _, let code, let message):
            if !(200..<300).contains(httpStatus) {
                return QuarkError.httpStatus(httpStatus)
            }
            return QuarkError.apiError(code: code, message: message)
        }
    }

    public func getShareToken(shareID: String, passcode: String = "") async throws -> QuarkShareInfo {
        do {
            let token = try await shareCore.getShareToken(shareID: shareID, passcode: passcode)
            return QuarkShareInfo(stoken: token.stoken, title: token.title, shareID: token.shareID)
        } catch {
            throw Self.mapShareCoreError(error)
        }
    }

    private func shareDetailPage(shareID: String, stoken: String, pdirFID: String, page: Int) async throws -> (items: [QuarkShareFile], total: Int?) {
        do {
            let result = try await shareCore.shareDetailPage(
                shareID: shareID,
                stoken: stoken,
                pdirFID: pdirFID,
                page: page
            )
            let files = result.items.map { item in
                QuarkShareFile(
                    fid: item.fid,
                    fileName: item.fileName,
                    isDirectory: item.isDirectory,
                    size: item.size,
                    formatType: item.formatType,
                    parentFID: item.parentFID,
                    relativePath: item.relativePath,
                    shareFidToken: item.shareFidToken,
                    category: item.category
                )
            }
            return (files, result.total)
        } catch {
            throw Self.mapShareCoreError(error)
        }
    }

    public func listShareFiles(shareID: String, passcode: String = "") async throws -> QuarkShareListing {
        do {
            let result = try await shareCore.listShareFiles(shareID: shareID, passcode: passcode)
            let files = result.files.map { item in
                QuarkShareFile(
                    fid: item.fid,
                    fileName: item.fileName,
                    isDirectory: item.isDirectory,
                    size: item.size,
                    formatType: item.formatType,
                    parentFID: item.parentFID,
                    relativePath: item.relativePath,
                    shareFidToken: item.shareFidToken,
                    category: item.category
                )
            }
            let info = QuarkShareInfo(
                stoken: result.token.stoken,
                title: result.token.title,
                shareID: result.token.shareID
            )
            return QuarkShareListing(
                info: info,
                files: files,
                skippedDirectoryCount: result.skippedDirectoryCount
            )
        } catch {
            throw Self.mapShareCoreError(error)
        }
    }

    /// Quark binds each file's `share_fid_token` to the `stoken` that was
    /// current when the directory was listed. Before previewing a file we ask
    /// for the token under the same fresh `stoken` used by the preview call.
    public func freshShareFileToken(
        shareID: String,
        stoken: String,
        fid: String,
        pdirFID: String?
    ) async throws -> String {
        do {
            return try await shareCore.freshShareFileToken(
                shareID: shareID,
                stoken: stoken,
                fid: fid,
                pdirFID: pdirFID
            )
        } catch {
            throw Self.mapShareCoreError(error)
        }
    }

    public func videoPreview(
        shareID: String,
        stoken: String,
        fid: String,
        fidToken: String,
        pdirFID: String? = nil,
        passcode: String = "",
        cookie: String? = nil
    ) async throws -> QuarkPlaybackInfo {
        do {
            let preview = try await shareCore.videoPreview(
                shareID: shareID,
                stoken: stoken,
                fid: fid,
                fidToken: fidToken,
                pdirFID: pdirFID,
                passcode: passcode,
                cookie: cookie
            )
            return QuarkPlaybackInfo(
                url: preview.url,
                format: preview.format,
                width: preview.width,
                height: preview.height,
                resolution: preview.resolution,
                duration: preview.duration,
                size: preview.size,
                codec: preview.codec,
                right: preview.right,
                transcodingStatus: preview.transcodingStatus
            )
        } catch {
            throw Self.mapShareCoreError(error)
        }
    }

    // MARK: Authenticated share save + own-drive transcoded playback

    /// Saves a shared file to the signed-in account's own drive through
    /// Quark's official share/save API. This is a write operation that consumes
    /// the account's quota; callers must make it explicit to the user.
    public func saveShareFile(
        shareID: String,
        stoken: String,
        fid: String,
        fidToken: String,
        cookie: String,
        toPdirFID: String = "0",
        pdirFID: String = "0"
    ) async throws -> String {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        let body: [String: Any] = [
            "fid_list": [fid],
            "fid_token_list": [fidToken],
            "to_pdir_fid": toPdirFID.isEmpty ? "0" : toPdirFID,
            "pwd_id": shareID,
            "stoken": stoken,
            "pdir_fid": pdirFID.isEmpty ? "0" : pdirFID,
            "scene": "link"
        ]
        let request = try Self.makeRequest(
            url: shareBaseURL.appendingPathComponent("share/sharepage/save"),
            method: "POST",
            query: Self.defaultQuery(extra: ["app": "clouddrive"]),
            body: try JSONSerialization.data(withJSONObject: body),
            cookie: cookie
        )
        let object = try await sendJSON(request)
        guard let data = object["data"] as? [String: Any],
              let taskID = data["task_id"] as? String, !taskID.isEmpty else {
            throw QuarkError.invalidResponse("转存响应缺少 data.task_id")
        }
        return taskID
    }

    public func pollSaveTask(taskID: String, cookie: String, retryIndex: Int = 0) async throws -> QuarkSaveTaskState {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        let request = try Self.makeRequest(
            url: shareBaseURL.appendingPathComponent("task"),
            query: Self.defaultQuery(extra: [
                "task_id": taskID,
                "retry_index": String(max(0, retryIndex))
            ]),
            cookie: cookie
        )
        let object = try await sendJSON(request)
        let data = object["data"] as? [String: Any] ?? [:]
        let status = (data["status"] as? NSNumber)?.intValue ?? (data["status"] as? Int)
        let taskIDValue = (data["task_id"] as? String) ?? taskID
        let message = (data["task_title"] as? String) ?? (data["message"] as? String) ?? (object["message"] as? String)
        var savedFIDs: [String] = []
        if let saveAs = data["save_as"] as? [String: Any],
           let top = saveAs["save_as_top_fids"] as? [String] {
            savedFIDs = top
        } else if let top = data["save_as_top_fids"] as? [String] {
            savedFIDs = top
        }
        let finished = status == 2 || (status == nil && !savedFIDs.isEmpty)
        return QuarkSaveTaskState(
            taskID: taskIDValue,
            status: status,
            finished: finished,
            savedFIDs: savedFIDs,
            message: message
        )
    }

    public func waitForSaveTask(
        taskID: String,
        cookie: String,
        pollIntervalNanoseconds: UInt64 = 500_000_000,
        maxAttempts: Int = 120
    ) async throws -> QuarkSaveTaskState {
        for attempt in 0..<max(1, maxAttempts) {
            try Task.checkCancellation()
            let state = try await pollSaveTask(taskID: taskID, cookie: cookie, retryIndex: attempt)
            if state.finished { return state }
            if state.status == 3 {
                throw QuarkError.apiError(code: state.status, message: state.message ?? "转存任务失败")
            }
            if attempt + 1 < maxAttempts {
                try await Task.sleep(nanoseconds: pollIntervalNanoseconds)
            }
        }
        throw QuarkError.expiredOrCancelled("夸克转存任务等待超时，请稍后重试")
    }

    /// Asks Quark for an online-playable address of a file already in the
    /// signed-in account's drive (after an official share save).
    public func playProjectVideo(fid: String, cookie: String) async throws -> QuarkPlaybackInfo {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        let body: [String: Any] = [
            "fid": fid,
            "resolutions": "low,normal,high,super,2k,4k",
            "supports": "fmp4_av,m3u8,dolby_vision"
        ]
        let request = try Self.makeRequest(
            url: shareBaseURL.appendingPathComponent("file/v2/play/project"),
            method: "POST",
            query: Self.defaultQuery(),
            headers: ["User-Agent": Self.desktopUA],
            body: try JSONSerialization.data(withJSONObject: body),
            cookie: cookie
        )
        let object = try await sendJSON(request)
        guard let data = object["data"] as? [String: Any],
              let videoList = data["video_list"] as? [[String: Any]] else {
            throw QuarkError.invalidResponse("播放地址响应缺少 data.video_list")
        }
        let candidates: [(priority: Int, info: QuarkPlaybackInfo)] = videoList.compactMap { item in
            let videoInfo = item["video_info"] as? [String: Any] ?? [:]
            guard let urlString = videoInfo["url"] as? String, !urlString.isEmpty,
                  let url = URL(string: urlString), url.scheme?.lowercased().hasPrefix("http") == true else {
                return nil
            }
            let resolution = (item["resolution"] as? String)
                ?? (videoInfo["resolution"] as? String)
                ?? (videoInfo["resoultion"] as? String)
            let info = QuarkPlaybackInfo(
                url: url,
                format: (videoInfo["format"] as? String) ?? "",
                width: (videoInfo["width"] as? NSNumber)?.intValue,
                height: (videoInfo["height"] as? NSNumber)?.intValue,
                resolution: resolution,
                duration: (videoInfo["duration"] as? NSNumber)?.doubleValue,
                size: (videoInfo["size"] as? NSNumber)?.int64Value,
                codec: videoInfo["codec"] as? String,
                right: nil,
                transcodingStatus: nil
            )
            return (Self.resolutionPriority(resolution), info)
        }
        guard let best = candidates.max(by: { $0.priority < $1.priority }) else {
            throw QuarkError.apiError(code: nil, message: "没有可用的转码播放地址（可能未开通转码或文件不可播放）")
        }
        return best.info
    }

    private static func resolutionPriority(_ raw: String?) -> Int {
        switch raw?.lowercased() ?? "" {
        case "4k", "2160p": return 6
        case "2k", "1440p": return 5
        case "super", "high", "1080p": return 4
        case "normal", "720p": return 3
        case "low", "480p": return 2
        case "": return 1
        default: return 0
        }
    }

    // MARK: Official cleanup of a saved test file

    public func deleteFiles(fids: [String], cookie: String) async throws -> String? {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        guard !fids.isEmpty else { return nil }
        let body: [String: Any] = [
            "action_type": 2,
            "filelist": fids,
            "exclude_fids": []
        ]
        let request = try Self.makeRequest(
            url: shareBaseURL.appendingPathComponent("file/delete"),
            method: "POST",
            query: Self.defaultQuery(extra: ["uc_param_str": ""]),
            body: try JSONSerialization.data(withJSONObject: body),
            cookie: cookie
        )
        let object = try await sendJSON(request)
        let data = object["data"] as? [String: Any]
        return (data?["task_id"] as? String) ?? (object["task_id"] as? String)
    }

    public func recycleList(cookie: String, page: Int = 1, size: Int = 100) async throws -> [QuarkRecycleRecord] {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        let request = try Self.makeRequest(
            url: shareBaseURL.appendingPathComponent("file/recycle/list"),
            query: Self.defaultQuery(extra: [
                "_page": String(max(1, page)),
                "_size": String(max(1, size)),
                "uc_param_str": ""
            ]),
            cookie: cookie
        )
        let object = try await sendJSON(request)
        let data = object["data"] as? [String: Any] ?? [:]
        let list = (data["list"] as? [[String: Any]]) ?? []
        return list.compactMap { item in
            guard let recordID = item["record_id"] as? String, !recordID.isEmpty else { return nil }
            let fid = (item["fid"] as? String) ?? ""
            let name = (item["file_name"] as? String) ?? (item["record_name"] as? String)
            return QuarkRecycleRecord(recordID: recordID, fid: fid, fileName: name)
        }
    }

    public func recycleRemove(recordIDs: [String], cookie: String) async throws {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        guard !recordIDs.isEmpty else { return }
        let body: [String: Any] = [
            "select_mode": 2,
            "record_list": recordIDs
        ]
        let request = try Self.makeRequest(
            url: shareBaseURL.appendingPathComponent("file/recycle/remove"),
            method: "POST",
            query: Self.defaultQuery(extra: ["uc_param_str": ""]),
            body: try JSONSerialization.data(withJSONObject: body),
            cookie: cookie
        )
        _ = try await sendJSON(request)
    }

    /// Moves a temporarily saved file to the recycle bin and permanently
    /// clears its recycle record. Used only after explicit user consent.
    public func cleanupSavedFile(
        fid: String,
        cookie: String,
        pollIntervalNanoseconds: UInt64 = 500_000_000,
        maxAttempts: Int = 120
    ) async throws -> Int {
        let taskID = try await deleteFiles(fids: [fid], cookie: cookie)
        if let taskID, !taskID.isEmpty {
            _ = try await waitForSaveTask(
                taskID: taskID,
                cookie: cookie,
                pollIntervalNanoseconds: pollIntervalNanoseconds,
                maxAttempts: maxAttempts
            )
        }
        for page in 1...5 {
            let records = try await recycleList(cookie: cookie, page: page, size: 100)
            if records.isEmpty { break }
            let matching = records.filter { $0.fid == fid }.map(\.recordID)
            if !matching.isEmpty {
                try await recycleRemove(recordIDs: matching, cookie: cookie)
                return matching.count
            }
        }
        return 0
    }

    // MARK: Authenticated download URL (own drive)

    public func getDownloadURL(fileID: String, cookie: String) async throws -> URL {
        guard !cookie.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw QuarkError.notAuthenticated
        }
        let body = try JSONSerialization.data(withJSONObject: ["fids": [fileID]])
        do {
            let request = try Self.makeRequest(
                url: downloadBaseURL.appendingPathComponent("file/download"),
                method: "POST",
                query: Self.defaultQuery(extra: ["pr": "ucpro", "fr": "pc"]),
                body: body,
                cookie: cookie
            )
            return try await sendDownloadRequest(request)
        } catch let error as QuarkError {
            if case .apiError(let code, let message) = error, code == 23018 || message.localizedCaseInsensitiveContains("size limit") {
                // Desktop client channel for large-file download; still an official
                // Quark endpoint and still subject to the account's own limits.
                let request = try Self.makeRequest(
                    url: downloadBaseURL.appendingPathComponent("file/download"),
                    method: "POST",
                    query: Self.defaultQuery(extra: [
                        "pr": "ucpro", "fr": "pc", "sys": "win32", "ve": "2.5.56", "ut": "", "guid": ""
                    ]),
                    headers: ["User-Agent": Self.desktopUA],
                    body: body,
                    cookie: cookie
                )
                return try await sendDownloadRequest(request)
            }
            throw error
        }
    }

    private func sendDownloadRequest(_ request: URLRequest) async throws -> URL {
        let (data, response) = try await send(request)
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw QuarkError.invalidResponse("下载地址响应不是 JSON（HTTP \(response.statusCode)）")
        }
        let status = (object["status"] as? NSNumber)?.intValue
        let code = (object["code"] as? NSNumber)?.intValue
        let message = (object["message"] as? String) ?? "未知错误"
        if let status, status != 200 || (code != nil && code != 0) {
            if status == 401 || status == 403 { throw QuarkError.notAuthenticated }
            throw QuarkError.apiError(code: code, message: message)
        }
        guard let payload = object["data"] else {
            throw QuarkError.invalidResponse("下载地址响应缺少 data")
        }
        var urlString: String?
        if let array = payload as? [[String: Any]], let first = array.first {
            urlString = first["download_url"] as? String
        } else if let dict = payload as? [String: Any] {
            urlString = dict["download_url"] as? String
            if urlString == nil, let task = dict["task_resp"] as? [String: Any],
               let inner = task["data"] as? [[String: Any]], let first = inner.first {
                urlString = first["download_url"] as? String
            }
        }
        guard let urlString, let url = URL(string: urlString) else {
            throw QuarkError.apiError(code: code, message: "未返回可用的下载地址（\(message)）")
        }
        return url
    }
}

// MARK: - Unified cloud-drive provider

extension QuarkClient: CloudDriveShareProvider {
    public var providerKind: CloudDriveProviderKind { .quark }

    public func loadShareListing(shareID: String, passcode: String) async throws -> CloudDriveShareListing {
        let listing = try await listShareFiles(shareID: shareID, passcode: passcode)
        let files = listing.files.map { file in
            CloudDriveShareFile(
                provider: .quark,
                fileID: file.fid,
                fileName: file.fileName,
                isDirectory: file.isDirectory,
                isVideo: file.isVideo,
                size: file.size,
                relativePath: file.relativePath,
                parentID: file.parentFID,
                fileToken: file.shareFidToken
            )
        }
        return CloudDriveShareListing(
            provider: .quark,
            shareID: listing.info.shareID,
            title: listing.info.title,
            files: files,
            skippedDirectoryCount: listing.skippedDirectoryCount
        )
    }

    public func playbackInfo(
        for file: CloudDriveShareFile,
        shareID: String,
        passcode: String,
        options: CloudDrivePlaybackOptions
    ) async throws -> CloudDrivePlaybackInfo {
        guard file.provider == .quark else {
            throw QuarkError.invalidResponse("选集不属于夸克网盘")
        }
        let info = try await getShareToken(shareID: shareID, passcode: passcode)
        let freshToken = try await freshShareFileToken(
            shareID: shareID,
            stoken: info.stoken,
            fid: file.fileID,
            pdirFID: file.parentID
        )
        let preview = try await videoPreview(
            shareID: shareID,
            stoken: info.stoken,
            fid: file.fileID,
            fidToken: freshToken,
            pdirFID: file.parentID,
            passcode: passcode,
            cookie: options.cookie
        )
        return CloudDrivePlaybackInfo(
            provider: .quark,
            url: preview.url,
            format: preview.format,
            qualityLabel: preview.qualityLabel,
            resolution: preview.resolution,
            width: preview.width,
            height: preview.height,
            duration: preview.duration,
            size: preview.size,
            codec: preview.codec,
            right: preview.right,
            transcodingStatus: preview.transcodingStatus
        )
    }
}
