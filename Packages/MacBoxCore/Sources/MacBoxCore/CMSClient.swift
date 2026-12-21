import Foundation

/// Apple CMS JSON API client. Stateless and reusable from macOS and iOS.
public struct CMSClient: Sendable {
    public let httpClient: any HTTPClient

    public init(httpClient: any HTTPClient = URLSessionHTTPClient()) {
        self.httpClient = httpClient
    }

    public func fetchCategories(baseURL: URL) async throws -> [CMSCategory] {
        let url = try CMSRequestBuilder.categoriesURL(baseURL: baseURL)
        let data = try await fetch(url: url)
        return try CMSResponseParser.parseCategories(from: data)
    }

    public func fetchVideos(baseURL: URL, categoryId: String?, page: Int) async throws -> CMSPage {
        let url = try CMSRequestBuilder.videosURL(baseURL: baseURL, categoryId: categoryId, page: page)
        let data = try await fetch(url: url)
        return try CMSResponseParser.parseList(from: data, baseURL: baseURL)
    }

    public func search(baseURL: URL, keyword: String, page: Int) async throws -> CMSPage {
        let trimmed = keyword.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw CMSError.invalidKeyword }
        let url = try CMSRequestBuilder.searchURL(baseURL: baseURL, keyword: trimmed, page: page)
        let data = try await fetch(url: url)
        return try CMSResponseParser.parseList(from: data, baseURL: baseURL)
    }

    /// Loads video detail. Tries `ac=detail&ids=...` first, then falls back to
    /// the legacy `ac=videolist&ids=...` endpoint when the primary endpoint is
    /// rejected, returns malformed JSON, an empty list, or no episodes.
    public func fetchDetail(baseURL: URL, videoID: String) async throws -> CMSVideoDetail {
        let id = videoID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else { throw CMSError.invalidVideoID }

        let primaryURL = try CMSRequestBuilder.detailURL(baseURL: baseURL, videoId: id)
        let legacyURL = try CMSRequestBuilder.legacyDetailURL(baseURL: baseURL, videoId: id)

        let primaryResult: Result<CMSVideoDetail, Error>
        do {
            primaryResult = .success(try await fetchDetailOnce(url: primaryURL, baseURL: baseURL))
        } catch {
            primaryResult = .failure(error)
        }

        switch primaryResult {
        case .success(let detail):
            if !detail.playSources.isEmpty {
                return detail
            }
            if let legacy = try? await fetchDetailOnce(url: legacyURL, baseURL: baseURL),
               !legacy.playSources.isEmpty {
                return legacy
            }
            return detail
        case .failure(let error):
            if let cmsError = error as? CMSError {
                switch cmsError {
                case .network, .httpStatus, .invalidURL, .invalidKeyword, .invalidVideoID:
                    throw cmsError
                case .apiError, .invalidJSON, .invalidResponse, .emptyDetail:
                    break
                }
            } else if error is CancellationError {
                throw error
            }
            do {
                return try await fetchDetailOnce(url: legacyURL, baseURL: baseURL)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw error
            }
        }
    }

    private func fetchDetailOnce(url: URL, baseURL: URL) async throws -> CMSVideoDetail {
        let data = try await fetch(url: url)
        return try CMSResponseParser.parseDetail(from: data, baseURL: baseURL)
    }

    private func fetch(url: URL) async throws -> Data {
        let request = HTTPRequestFactory.request(url: url)
        let (data, response) = try await httpClient.send(request)
        guard (200..<300).contains(response.statusCode) else {
            throw CMSError.httpStatus(response.statusCode)
        }
        return data
    }
}

/// Loads a remote TVBox-style configuration through the same testable HTTP
/// transport. Validates the URL, HTTP status and JSON shape.
public struct RemoteConfigService: Sendable {
    public let httpClient: any HTTPClient

    public init(httpClient: any HTTPClient = URLSessionHTTPClient()) {
        self.httpClient = httpClient
    }

    public func fetchConfig(from url: URL) async throws -> (rawContent: String, config: TVBoxConfig) {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https", url.host != nil else {
            throw CMSError.invalidURL("远程配置必须是有效的 HTTP(S) 地址")
        }
        let request = HTTPRequestFactory.request(url: url, timeout: 25)
        let (data, response) = try await httpClient.send(request)
        guard (200..<300).contains(response.statusCode) else {
            throw CMSError.httpStatus(response.statusCode)
        }
        guard !data.isEmpty else {
            throw TVBoxConfigError.emptyContent
        }
        // FongMi-compatible decode: handles plain JSON, JSONC comments and
        // image/base64-wrapped configs (e.g. 饭太硬) before storing raw text.
        let raw = try TVBoxConfigParser.decodeText(from: data)
        let config = try TVBoxConfigParser.parse(jsonString: raw)
        return (raw, config)
    }
}
