import Foundation

public struct QuarkQRLogin: Equatable, Sendable, CustomStringConvertible {
    let token: String
    public let loginURL: URL
    public let createdAt: Date

    init(token: String, loginURL: URL, createdAt: Date = Date()) {
        self.token = token
        self.loginURL = loginURL
        self.createdAt = createdAt
    }

    public var description: String { "QuarkQRLogin(loginURL: redacted, createdAt: \(createdAt))" }
}

public enum QuarkQRPollResult: Equatable, Sendable {
    case waiting
    case authorized(serviceTicket: String)
    case expired(String)
    case failed(String)
}

// MARK: - Isolated cookie jar for the Quark web login flow

/// Manual cookie jar for Quark's official web/CAS login flow. URLSession's
/// automatic cookie storage is disabled so redirects and cross-host CAS
/// cookies stay deterministic and testable, and so CAS cookies never leak
/// into the persisted cloud-drive session.
final class QuarkAuthCookieJar: @unchecked Sendable {
    private let lock = NSLock()
    private var cookies: [String: HTTPCookie] = [:]

    func clear() {
        lock.lock(); defer { lock.unlock() }
        cookies.removeAll()
    }

    func ingest(response: HTTPURLResponse, requestURL: URL) {
        let url = response.url ?? requestURL
        var rawHeaders: [String: String] = [:]
        for (key, value) in response.allHeaderFields {
            guard let key = key as? String, key.lowercased() == "set-cookie" else { continue }
            if let string = value as? String {
                rawHeaders["Set-Cookie"] = rawHeaders["Set-Cookie"].map { $0 + ", " + string } ?? string
            } else if let array = value as? [String] {
                let joined = array.joined(separator: ", ")
                rawHeaders["Set-Cookie"] = rawHeaders["Set-Cookie"].map { $0 + ", " + joined } ?? joined
            }
        }
        guard let setCookie = rawHeaders["Set-Cookie"], !setCookie.isEmpty else { return }
        ingest(setCookieHeader: setCookie, requestURL: url)
    }

    func ingest(setCookieHeader: String, requestURL: URL) {
        let parsed = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": setCookieHeader], for: requestURL)
        lock.lock(); defer { lock.unlock() }
        let now = Date()
        for cookie in parsed {
            let value = cookie.value.trimmingCharacters(in: .whitespacesAndNewlines)
            let expired = cookie.expiresDate.map { $0 <= now } ?? false
            if value.isEmpty || expired {
                // Expired/cleared cookies delete matching names.
                let keysToRemove = cookies.filter { $0.value.name == cookie.name }.map(\.key)
                for key in keysToRemove { cookies.removeValue(forKey: key) }
                continue
            }
            let path = cookie.path.isEmpty ? "/" : cookie.path
            let key = "\(cookie.domain.lowercased())|\(path)|\(cookie.name)"
            cookies[key] = cookie
        }
    }

    func cookieNames() -> [String] {
        lock.lock(); defer { lock.unlock() }
        return Array(Set(cookies.values.map(\.name))).sorted()
    }

    func cookieValue(name: String, for url: URL) -> String? {
        cookies(for: url).last(where: { $0.name == name })?.value
    }

    func cookieHeader(for url: URL) -> String {
        let matching = cookies(for: url).sorted { lhs, rhs in
            if lhs.path.count != rhs.path.count { return lhs.path.count > rhs.path.count }
            return lhs.name < rhs.name
        }
        var seen = Set<String>()
        var pairs: [String] = []
        for cookie in matching where seen.insert(cookie.name).inserted {
            let value = cookie.value.trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty { pairs.append("\(cookie.name)=\(value)") }
        }
        return pairs.joined(separator: "; ")
    }

    func authCookies(for url: URL) -> [String: String] {
        var result: [String: String] = [:]
        for cookie in cookies(for: url) {
            let value = cookie.value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !value.isEmpty, QuarkAuthService.authCookieNames.contains(cookie.name) else { continue }
            result[cookie.name] = value
        }
        return result
    }

    private func cookies(for url: URL) -> [HTTPCookie] {
        let now = Date()
        let host = url.host?.lowercased() ?? ""
        let path = url.path.isEmpty ? "/" : url.path
        lock.lock(); defer { lock.unlock() }
        var result: [HTTPCookie] = []
        var expiredKeys: [String] = []
        for (key, cookie) in cookies {
            if let expires = cookie.expiresDate, expires <= now {
                expiredKeys.append(key)
                continue
            }
            let domain = cookie.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
            let hostMatches = host == domain || host.hasSuffix("." + domain)
            guard hostMatches else { continue }
            let cookiePath = cookie.path.isEmpty ? "/" : cookie.path
            let pathMatches = cookiePath == "/" || path == cookiePath || path.hasPrefix(cookiePath.hasSuffix("/") ? cookiePath : cookiePath + "/")
            if pathMatches { result.append(cookie) }
        }
        for key in expiredKeys { cookies.removeValue(forKey: key) }
        return result
    }
}

// MARK: - Official Quark QR login service

/// Implements Quark's official web/mobile QR login handshake used by its own
/// web client: prime pan.quark.cn for the CSRF cookie, request a QR token, poll
/// the CAS ticket endpoint, exchange the one-time ticket for official web
/// cookies (including completing `__puus` via the cloud-drive API when the
/// web ticket only issues `__pus`), validate the session against the directory
/// API, then persist only through the injected secure store (Keychain in the
/// app). Cookies are never logged or displayed.
public final class QuarkAuthService: @unchecked Sendable {
    public static let qrHomeURL = URL(string: "https://pan.quark.cn/")!
    public static let qrTokenURL = URL(string: "https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin")!
    public static let qrPollURL = URL(string: "https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken")!
    public static let qrTargetPage = "https://su.quark.cn/4_eMHBJ"
    public static let accountInfoURL = URL(string: "https://pan.quark.cn/account/info")!
    public static let driveConfigURL = URL(string: "https://drive.quark.cn/1/clouddrive/config")!
    public static let driveListURL = URL(string: "https://drive.quark.cn/1/clouddrive/file/sort")!
    public static let drivePCListURL = URL(string: "https://drive-pc.quark.cn/1/clouddrive/file/sort")!

    static let browserUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    static let listUA = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36"
    static let authCookieNames = ["__pus", "__puus", "__kp", "__kps", "__ktd", "__uid"]

    private let session: URLSession
    private let httpClient: (any HTTPClient)?
    private let credentialStore: any QuarkCredentialStore
    private let jar = QuarkAuthCookieJar()

    public init(
        credentialStore: any QuarkCredentialStore = KeychainQuarkCredentialStore(),
        session: URLSession? = nil,
        httpClient: (any HTTPClient)? = nil
    ) {
        self.credentialStore = credentialStore
        self.httpClient = httpClient
        if let session {
            self.session = session
        } else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 25
            configuration.timeoutIntervalForResource = 60
            configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
            configuration.urlCache = nil
            configuration.httpShouldSetCookies = false
            configuration.httpCookieAcceptPolicy = .never
            configuration.httpAdditionalHeaders = [
                "Accept-Language": "zh-CN,zh;q=0.9",
                "Cache-Control": "no-cache",
                "Pragma": "no-cache"
            ]
            self.session = URLSession(configuration: configuration)
        }
    }

    // MARK: Stored credentials (Keychain-backed in the app)

    public func loadStoredCredentials() -> QuarkCredentials? {
        guard let data = try? credentialStore.loadCookieData(), !data.isEmpty else { return nil }
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let cookie = object["cookie"] as? String, !cookie.isEmpty else {
            return nil
        }
        let timestamp = (object["savedAt"] as? NSNumber)?.doubleValue ?? Date().timeIntervalSince1970
        return QuarkCredentials(cookie: cookie, savedAt: Date(timeIntervalSince1970: timestamp))
    }

    public func clearStoredCredentials() throws {
        try credentialStore.clearCookieData()
    }

    func saveCredentials(_ credentials: QuarkCredentials) throws {
        let object: [String: Any] = [
            "cookie": credentials.cookie,
            "savedAt": credentials.savedAt.timeIntervalSince1970
        ]
        let data = try JSONSerialization.data(withJSONObject: object)
        try credentialStore.saveCookieData(data)
    }

    // MARK: QR handshake

    /// Cookie names only (never values), for safe diagnostics/tests.
    func sessionCookieNamesForDiagnostics() -> [String] {
        jar.cookieNames()
    }

    public func createQRCode() async throws -> QuarkQRLogin {
        jar.clear()
        // Official web login opens pan.quark.cn first so the account endpoint
        // receives the host-scoped `ctoken` CSRF cookie and CAS receives its
        // own `_UP_*` session cookie. Missing this prime step is what caused
        // the post-scan exchange to return success without a session cookie.
        _ = try await send(
            Self.makeRequest(url: Self.qrHomeURL, cookie: "", accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
            failureContext: "打开夸克网盘首页"
        )
        guard let url = QueryEncoding.url(base: Self.qrTokenURL, items: [
            ("client_id", "532"),
            ("v", "1.2"),
            ("request_id", UUID().uuidString.lowercased())
        ]) else {
            throw QuarkError.invalidResponse("无法构造夸克二维码请求地址")
        }
        let data = try await send(
            Self.makeRequest(url: url, cookie: jar.cookieHeader(for: url)),
            failureContext: "获取二维码"
        )
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw QuarkError.invalidResponse("二维码接口响应不是 JSON")
        }
        if let status = Self.intValue(object["status"]), status != 2_000_000 {
            let message = (object["message"] as? String) ?? "未知错误"
            throw QuarkError.apiError(code: status, message: message)
        }
        guard let members = (object["data"] as? [String: Any])?["members"] as? [String: Any],
              let token = members["token"] as? String, !token.isEmpty else {
            throw QuarkError.invalidResponse("二维码接口未返回 token")
        }
        guard let loginURL = Self.buildLoginURL(token: token) else {
            throw QuarkError.invalidResponse("无法构造夸克二维码登录地址")
        }
        return QuarkQRLogin(token: token, loginURL: loginURL)
    }

    static func buildLoginURL(token: String) -> URL? {
        guard let base = URL(string: qrTargetPage) else { return nil }
        return QueryEncoding.url(base: base, items: [
            ("token", token),
            ("client_id", "532"),
            ("ssb", "weblogin"),
            ("uc_param_str", ""),
            ("uc_biz_str", "S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0")
        ])
    }

    public func pollQRCode(token: String) async throws -> QuarkQRPollResult {
        guard let url = QueryEncoding.url(base: Self.qrPollURL, items: [
            ("client_id", "532"),
            ("v", "1.2"),
            ("token", token),
            ("request_id", UUID().uuidString.lowercased())
        ]) else {
            throw QuarkError.invalidResponse("无法构造夸克轮询地址")
        }
        let data = try await send(
            Self.makeRequest(url: url, cookie: jar.cookieHeader(for: url)),
            failureContext: "查询扫码状态"
        )
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw QuarkError.invalidResponse("二维码轮询响应不是 JSON")
        }
        return Self.parsePollResponse(object)
    }

    static func parsePollResponse(_ object: [String: Any]) -> QuarkQRPollResult {
        let status = intValue(object["status"])
        let message = (object["message"] as? String) ?? ""
        let lowerMessage = message.lowercased()
        if let members = (object["data"] as? [String: Any])?["members"] as? [String: Any],
           let ticket = members["service_ticket"] as? String, !ticket.isEmpty,
           status == 2_000_000 {
            return .authorized(serviceTicket: ticket)
        }
        if status == 2_000_000 && lowerMessage == "ok" {
            return .waiting
        }
        if status == 5_000_4001 {
            return .waiting
        }
        let failureWords = ["expired", "timeout", "failed", "error", "invalid", "cancel", "过期", "超时", "失败", "取消", "失效"]
        if status == 5_000_4002 || status == 5_000_4003 || status == 5_000_4004
            || failureWords.contains(where: { lowerMessage.contains($0) }) {
            let text = message.isEmpty ? "二维码已过期或登录已取消，请刷新二维码后重试" : "夸克扫码登录失败：\(message)"
            return .expired(text)
        }
        return .waiting
    }

    public func exchange(serviceTicket: String) async throws -> QuarkCredentials {
        guard !serviceTicket.isEmpty else {
            throw QuarkError.invalidResponse("登录服务票据为空")
        }
        guard let url = QueryEncoding.url(base: Self.accountInfoURL, items: [
            ("st", serviceTicket),
            ("lw", "scan")
        ]) else {
            throw QuarkError.invalidResponse("无法构造夸克登录交换地址")
        }
        let ctoken = jar.cookieValue(name: "ctoken", for: Self.accountInfoURL) ?? ""
        let data = try await send(
            Self.makeRequest(
                url: url,
                cookie: jar.cookieHeader(for: url),
                accept: "application/json, text/plain, */*",
                ctoken: ctoken
            ),
            failureContext: "交换登录凭证"
        )
        // The JSON body contains account details; only inspect success/code
        // and never log, display or persist the body.
        if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let success = object["success"] as? Bool, !success {
                let code = (object["code"] as? String) ?? ""
                if code == "AUTH_ERROR:50051" {
                    throw QuarkError.expiredOrCancelled("夸克登录票据已失效，请刷新二维码")
                }
                throw QuarkError.invalidResponse("夸克拒绝签发登录凭证，请刷新二维码")
            }
            if let status = Self.intValue(object["status"]), status != 200, status != 2_000_000 {
                let message = (object["message"] as? String) ?? "登录交换失败"
                throw QuarkError.apiError(code: status, message: message)
            }
        }
        var auth = jar.authCookies(for: Self.accountInfoURL)
        if auth["__puus"] == nil || auth["__puus"]?.isEmpty == true {
            guard auth["__pus"]?.isEmpty == false else {
                throw QuarkError.invalidResponse("扫码已确认，但夸克账号接口没有返回登录 Cookie，请重新扫码")
            }
            try await completeWebSession(auth: &auth)
        }
        let cookie = Self.authHeader(from: auth)
        guard !cookie.isEmpty else {
            throw QuarkError.invalidResponse("扫码已确认，但未获得夸克网盘会话凭证，请重新扫码")
        }
        try await validateSession(cookie: cookie, auth: &auth)
        let finalCookie = Self.authHeader(from: auth)
        guard !finalCookie.isEmpty else {
            throw QuarkError.invalidResponse("夸克会话校验后未获得有效凭证，请重新扫码")
        }
        let credentials = QuarkCredentials(cookie: finalCookie)
        try saveCredentials(credentials)
        return credentials
    }

    /// A web service ticket may only issue `__pus`; open the official drive
    /// config/list endpoints with only the account cookies to obtain `__puus`.
    private func completeWebSession(auth: inout [String: String]) async throws {
        let steps: [(url: URL, query: [(String, String)], cookieURL: URL, ua: String, referer: String)] = [
            (
                Self.driveConfigURL,
                [("pr", "ucpro"), ("fr", "pc")],
                Self.driveConfigURL,
                Self.listUA,
                "https://pan.quark.cn"
            ),
            (
                Self.drivePCListURL,
                [
                    ("pr", "ucpro"), ("fr", "pc"), ("uc_param_str", ""),
                    ("pdir_fid", "0"), ("_page", "1"), ("_size", "50"), ("_fetch_total", "1")
                ],
                Self.drivePCListURL,
                Self.browserUA,
                "https://pan.quark.cn/"
            )
        ]
        for step in steps {
            guard let url = QueryEncoding.url(base: step.url, items: step.query) else { continue }
            let header = Self.authHeader(from: auth)
            let request = Self.makeRequest(
                url: url,
                cookie: header,
                accept: "application/json, text/plain, */*",
                userAgent: step.ua,
                referer: step.referer
            )
            do {
                _ = try await send(request, failureContext: "补全夸克网盘登录会话")
            } catch let error as QuarkError {
                // Some list endpoints may return an error while still issuing
                // Set-Cookie; continue only if a follow-up response can fill it.
                if case .httpStatus(let code) = error, code == 401 { throw error }
                continue
            }
            let endpointAuth = jar.authCookies(for: step.cookieURL)
            for (name, value) in endpointAuth where !value.isEmpty {
                auth[name] = value
            }
            if auth["__puus"]?.isEmpty == false { return }
        }
        throw QuarkError.invalidResponse("扫码已确认，但夸克网盘接口没有补发完整登录凭证，请重新扫码")
    }

    private func validateSession(cookie: String, auth: inout [String: String]) async throws {
        let url = try queryURL(base: Self.driveListURL, items: [
            ("pr", "ucpro"), ("fr", "pc"), ("uc_param_str", ""),
            ("pdir_fid", "0"), ("_page", "1"), ("_size", "100"), ("_fetch_total", "1"),
            ("fetch_all_file", "1"), ("fetch_risk_file_name", "1")
        ])
        let request = Self.makeRequest(
            url: url,
            cookie: cookie,
            accept: "application/json, text/plain, */*",
            userAgent: Self.listUA,
            referer: "https://pan.quark.cn"
        )
        let data = try await send(request, failureContext: "校验夸克登录会话")
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw QuarkError.invalidResponse("夸克会话校验响应不是 JSON，请重新扫码")
        }
        let status = Self.intValue(object["status"])
        let code = Self.intValue(object["code"])
        if status == 401 || code == 31001 {
            throw QuarkError.notAuthenticated
        }
        guard status == 200, code == 0, let dataObject = object["data"] as? [String: Any], dataObject["list"] is [[String: Any]] else {
            let message = (object["message"] as? String) ?? "未知错误"
            throw QuarkError.invalidResponse("夸克会话校验失败：\(message)，请重新扫码")
        }
        // The validation request may refresh auth cookies; keep the latest.
        for (name, value) in jar.authCookies(for: Self.driveListURL) where !value.isEmpty {
            auth[name] = value
        }
    }

    private func queryURL(base: URL, items: [(String, String)]) throws -> URL {
        guard let result = QueryEncoding.url(base: base, items: items) else {
            throw QuarkError.invalidResponse("无法构造夸克请求地址")
        }
        return result
    }

    public func authorize(
        qrToken: String,
        pollIntervalNanoseconds: UInt64 = 2_000_000_000,
        timeoutSeconds: TimeInterval = 300
    ) async throws -> QuarkCredentials {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while Date() < deadline {
            try Task.checkCancellation()
            let result = try await pollQRCode(token: qrToken)
            switch result {
            case .waiting:
                if Date() >= deadline { break }
                try await Task.sleep(nanoseconds: pollIntervalNanoseconds)
            case .authorized(let ticket):
                return try await exchange(serviceTicket: ticket)
            case .expired(let message), .failed(let message):
                throw QuarkError.expiredOrCancelled(message)
            }
        }
        throw QuarkError.expiredOrCancelled("二维码登录超时，请刷新二维码后重试")
    }

    static func authHeader(from auth: [String: String]) -> String {
        authCookieNames.compactMap { name -> String? in
            guard let value = auth[name]?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
            return "\(name)=\(value)"
        }.joined(separator: "; ")
    }

    // MARK: Request plumbing

    private static func makeRequest(
        url: URL,
        cookie: String,
        accept: String = "application/json, text/plain, */*",
        userAgent: String = QuarkAuthService.browserUA,
        referer: String = "https://pan.quark.cn/",
        ctoken: String = ""
    ) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 25
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.httpShouldHandleCookies = false
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue("zh-CN,zh;q=0.9", forHTTPHeaderField: "Accept-Language")
        request.setValue("https://pan.quark.cn", forHTTPHeaderField: "Origin")
        request.setValue(referer, forHTTPHeaderField: "Referer")
        if !cookie.isEmpty {
            request.setValue(cookie, forHTTPHeaderField: "Cookie")
        }
        if !ctoken.isEmpty {
            request.setValue(ctoken, forHTTPHeaderField: "X-CSRF-Token")
        }
        return request
    }

    private func send(_ request: URLRequest, failureContext: String) async throws -> Data {
        do {
            let result: (Data, HTTPURLResponse)
            if let httpClient {
                let response = try await httpClient.send(request)
                if let url = response.1.url ?? request.url {
                    jar.ingest(response: response.1, requestURL: url)
                }
                result = response
            } else {
                let delegate = QuarkAuthRedirectDelegate(jar: jar)
                let (data, response) = try await session.data(for: request, delegate: delegate)
                guard let http = response as? HTTPURLResponse else {
                    throw QuarkError.invalidResponse("登录服务响应无效")
                }
                jar.ingest(response: http, requestURL: http.url ?? request.url ?? Self.qrHomeURL)
                result = (data, http)
            }
            guard (200..<300).contains(result.1.statusCode) else {
                throw QuarkError.httpStatus(result.1.statusCode)
            }
            return result.0
        } catch let error as QuarkError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as URLError {
            throw QuarkError.network("\(failureContext)：\(URLSessionHTTPClient.describe(error))")
        } catch {
            throw QuarkError.network("\(failureContext)：\(error.localizedDescription)")
        }
    }

    private static func intValue(_ value: Any?) -> Int? {
        if let number = value as? NSNumber { return number.intValue }
        if let int = value as? Int { return int }
        if let string = value as? String { return Int(string) }
        return nil
    }
}

/// Captures Set-Cookie headers from redirect responses as well as the final
/// response, and only follows HTTPS redirects within quark.cn. Automatic
/// URLSession cookie storage stays disabled.
private final class QuarkAuthRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private let jar: QuarkAuthCookieJar

    init(jar: QuarkAuthCookieJar) {
        self.jar = jar
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        jar.ingest(response: response, requestURL: response.url ?? request.url ?? QuarkAuthService.qrHomeURL)
        guard let url = request.url,
              url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(),
              host == "quark.cn" || host.hasSuffix(".quark.cn") else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }
}
