import Foundation

/// Transport abstraction so CMS and config loading can be tested with a local
/// mock without touching the real network.
public protocol HTTPClient: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public final class URLSessionHTTPClient: HTTPClient, @unchecked Sendable {
    private let session: URLSession

    public init(session: URLSession? = nil) {
        if let session {
            self.session = session
        } else {
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 20
            configuration.timeoutIntervalForResource = 40
            configuration.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
            configuration.httpAdditionalHeaders = [
                "User-Agent": "MacBox/0.1 (macOS; local prototype)",
                "Accept": "application/json, text/plain, */*"
            ]
            self.session = URLSession(configuration: configuration)
        }
    }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else {
                throw CMSError.network("服务器响应无效")
            }
            return (data, http)
        } catch let error as CMSError {
            throw error
        } catch let error as URLError {
            throw CMSError.network(Self.describe(error))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw CMSError.network(error.localizedDescription)
        }
    }

    static func describe(_ error: URLError) -> String {
        switch error.code {
        case .timedOut: return "请求超时，请检查网络或接口地址"
        case .cannotFindHost, .dnsLookupFailed: return "无法解析服务器地址"
        case .cannotConnectToHost: return "无法连接到服务器"
        case .notConnectedToInternet: return "当前没有可用的网络连接"
        case .networkConnectionLost: return "网络连接已中断"
        case .unsupportedURL, .badURL: return "接口地址无效"
        case .cancelled: return "请求已取消"
        case .appTransportSecurityRequiresSecureConnection: return "系统安全策略阻止了明文 HTTP 请求"
        default: return error.localizedDescription
        }
    }
}

public enum HTTPRequestFactory {
    public static func request(url: URL, timeout: TimeInterval = 20) -> URLRequest {
        var request = URLRequest(url: url)
        request.timeoutInterval = timeout
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        request.setValue("MacBox/0.1 (macOS; local prototype)", forHTTPHeaderField: "User-Agent")
        request.setValue("application/json, text/plain, */*", forHTTPHeaderField: "Accept")
        return request
    }
}
