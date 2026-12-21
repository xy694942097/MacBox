import Foundation

// MARK: - UC cloud drive public share client

public enum UCError: Error, LocalizedError, Equatable, Sendable {
    case network(String)
    case httpStatus(Int)
    case notAuthenticated
    case rateLimited
    case invalidResponse(String)
    case apiError(code: Int?, message: String)
    case shareUnavailable(String)
    case emptyShare(String)

    public var errorDescription: String? {
        switch self {
        case .network(let detail):
            return "UC网盘请求失败：\(detail)"
        case .httpStatus(let code):
            if code == 429 { return "UC网盘请求过于频繁，请稍后重试" }
            return "UC网盘服务返回 HTTP \(code)"
        case .notAuthenticated:
            return "该 UC 网盘分享需要登录后访问，MacBox 当前仅支持公开分享播放"
        case .rateLimited:
            return "UC网盘请求过于频繁，请稍后重试"
        case .invalidResponse(let detail):
            return "UC网盘响应无法识别：\(detail)"
        case .apiError(_, let message):
            return "UC网盘接口返回错误：\(message)"
        case .shareUnavailable(let message):
            return message
        case .emptyShare(let message):
            return message
        }
    }
}

/// Public-share client for UC Drive. Protocol verified against the official
/// web share bundle `cloud-drive-web/2.21.6/share.js` (host `pc-api.uc.cn`,
/// query `pr=UCBrowser&fr=pc`, `Origin: https://drive.uc.cn`):
/// - `POST /1/clouddrive/share/sharepage/token`
/// - `GET  /1/clouddrive/share/sharepage/detail`
/// - `GET  /1/clouddrive/share/sharepage/video_preview`
///
/// Only read-only public-share calls are implemented. UC login, save/transfer
/// and delete flows are intentionally absent until the owner authorizes them.
public struct UCClient: CloudDriveShareProvider, Sendable {
    public let providerKind: CloudDriveProviderKind = .uc
    public let httpClient: any HTTPClient
    public let shareBaseURL = URL(string: "https://pc-api.uc.cn/1/clouddrive")!

    public init(httpClient: (any HTTPClient)? = nil) {
        self.httpClient = httpClient ?? URLSessionHTTPClient()
    }

    private var core: ShareCloudProtocolCore {
        ShareCloudProtocolCore(config: .uc, httpClient: httpClient)
    }

    // MARK: Error mapping

    static func mapCoreError(_ error: Error) -> Error {
        if error is CancellationError { return error }
        guard let core = error as? ShareCloudCoreError else { return error }
        switch core {
        case .network(let detail):
            return UCError.network(detail)
        case .httpStatus(let code):
            return UCError.httpStatus(code)
        case .notAuthenticated:
            return UCError.notAuthenticated
        case .rateLimited:
            return UCError.rateLimited
        case .invalidResponse(let detail):
            return UCError.invalidResponse(detail)
        case .emptyShare(let message):
            return UCError.emptyShare(message)
        case .apiError(_, let apiStatus, let code, let message):
            let effective = code ?? apiStatus
            switch effective {
            case 41006:
                return UCError.shareUnavailable("UC网盘分享不存在或已失效")
            case 41009:
                return UCError.shareUnavailable("UC网盘分享已被分享者删除")
            case 41012:
                return UCError.shareUnavailable("UC网盘分享已被分享者取消")
            case 41019:
                return UCError.shareUnavailable("UC网盘分享已过期")
            case 41010, 41011:
                return UCError.shareUnavailable("UC网盘分享内容违规或已失效")
            case 41022, 41023:
                return UCError.shareUnavailable("UC网盘分享正在审核中，暂不可访问")
            case 41029:
                return UCError.shareUnavailable("UC网盘分享者账号受限，无法访问")
            case 41031:
                return UCError.shareUnavailable("UC网盘分享访问受限")
            case 41036:
                return UCError.shareUnavailable("UC网盘分享文件尚未准备完成，请稍后重试")
            case 41007:
                return UCError.apiError(code: code, message: "UC网盘分享提取码错误")
            case 41008:
                return UCError.apiError(code: code, message: "该 UC 网盘分享需要提取码")
            case 41016:
                return UCError.apiError(code: code, message: "UC网盘分享令牌已失效，请重试")
            case 31001:
                return UCError.notAuthenticated
            default:
                return UCError.apiError(code: code, message: message)
            }
        }
    }

    // MARK: Public share protocol

    public func getShareToken(shareID: String, passcode: String = "") async throws -> ShareCloudToken {
        let id = shareID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty else {
            throw UCError.invalidResponse("UC网盘分享链接缺少分享 ID")
        }
        do {
            return try await core.getShareToken(shareID: id, passcode: passcode)
        } catch {
            throw Self.mapCoreError(error)
        }
    }

    public func listShareFiles(shareID: String, passcode: String = "") async throws -> CloudDriveShareListing {
        do {
            let result = try await core.listShareFiles(shareID: shareID, passcode: passcode)
            let files = result.files.map { item in
                CloudDriveShareFile(
                    provider: .uc,
                    fileID: item.fid,
                    fileName: item.fileName,
                    isDirectory: item.isDirectory,
                    isVideo: item.isVideo,
                    size: item.size,
                    relativePath: item.relativePath,
                    parentID: item.parentFID,
                    fileToken: item.shareFidToken
                )
            }
            return CloudDriveShareListing(
                provider: .uc,
                shareID: shareID,
                title: result.token.title,
                files: files,
                skippedDirectoryCount: result.skippedDirectoryCount
            )
        } catch {
            throw Self.mapCoreError(error)
        }
    }

    public func freshShareFileToken(
        shareID: String,
        stoken: String,
        fid: String,
        pdirFID: String?
    ) async throws -> String {
        do {
            return try await core.freshShareFileToken(
                shareID: shareID,
                stoken: stoken,
                fid: fid,
                pdirFID: pdirFID
            )
        } catch {
            throw Self.mapCoreError(error)
        }
    }

    public func videoPreview(
        shareID: String,
        stoken: String,
        fid: String,
        fidToken: String,
        pdirFID: String? = nil,
        passcode: String = "",
        cookie: String? = nil,
        cloudDriveST: String? = nil
    ) async throws -> CloudDrivePlaybackInfo {
        var headers: [String: String] = [:]
        if let cloudDriveST, !cloudDriveST.isEmpty {
            headers["x-clouddrive-st"] = cloudDriveST
        }
        do {
            let preview = try await core.videoPreview(
                shareID: shareID,
                stoken: stoken,
                fid: fid,
                fidToken: fidToken,
                pdirFID: pdirFID,
                passcode: passcode,
                cookie: cookie,
                headers: headers
            )
            let qualityLabel = CloudDriveQualityLabel.make(
                resolution: preview.resolution,
                width: preview.width,
                height: preview.height,
                codec: preview.codec,
                format: preview.format,
                url: preview.url
            )
            return CloudDrivePlaybackInfo(
                provider: .uc,
                url: preview.url,
                format: preview.format,
                qualityLabel: qualityLabel,
                resolution: preview.resolution,
                width: preview.width,
                height: preview.height,
                duration: preview.duration,
                size: preview.size,
                codec: preview.codec,
                right: preview.right,
                transcodingStatus: preview.transcodingStatus
            )
        } catch {
            throw Self.mapCoreError(error)
        }
    }

    // MARK: CloudDriveShareProvider

    public func loadShareListing(shareID: String, passcode: String) async throws -> CloudDriveShareListing {
        try await listShareFiles(shareID: shareID, passcode: passcode)
    }

    public func playbackInfo(
        for file: CloudDriveShareFile,
        shareID: String,
        passcode: String,
        options: CloudDrivePlaybackOptions
    ) async throws -> CloudDrivePlaybackInfo {
        guard file.provider == .uc else {
            throw UCError.invalidResponse("选集不属于 UC 网盘")
        }
        let token = try await getShareToken(shareID: shareID, passcode: passcode)
        let freshToken = try await freshShareFileToken(
            shareID: shareID,
            stoken: token.stoken,
            fid: file.fileID,
            pdirFID: file.parentID
        )
        return try await videoPreview(
            shareID: shareID,
            stoken: token.stoken,
            fid: file.fileID,
            fidToken: freshToken,
            pdirFID: file.parentID,
            passcode: passcode,
            cookie: options.cookie
        )
    }
}
