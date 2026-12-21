import Foundation

// MARK: - Unified cloud-drive provider models

/// The three providers MacBox currently resolves through the Wogg source.
/// Keep this vocabulary small and value-based so the same abstraction can be
/// ported to Dart Core later.
public enum CloudDriveProviderKind: String, CaseIterable, Equatable, Sendable {
    case quark
    case aliyun
    case uc

    public var displayName: String {
        switch self {
        case .quark: return "夸克网盘"
        case .aliyun: return "阿里云盘"
        case .uc: return "UC网盘"
        }
    }

    /// Provider label used by `WoggHTMLParser.parseCloudLinks`.
    public var linkProviderName: String { displayName }
}

public struct CloudDriveShareFile: Equatable, Sendable, Identifiable {
    public let provider: CloudDriveProviderKind
    public let fileID: String
    public let fileName: String
    public let isDirectory: Bool
    public let isVideo: Bool
    public let size: Int64?
    public let relativePath: String
    public let parentID: String?
    /// Quark/UC `share_fid_token`.
    public let fileToken: String?
    /// Aliyun file drive id.
    public let driveID: String?

    public var id: String { "\(provider.rawValue)|\(fileID)" }

    public init(
        provider: CloudDriveProviderKind,
        fileID: String,
        fileName: String,
        isDirectory: Bool,
        isVideo: Bool,
        size: Int64?,
        relativePath: String,
        parentID: String? = nil,
        fileToken: String? = nil,
        driveID: String? = nil
    ) {
        self.provider = provider
        self.fileID = fileID
        self.fileName = fileName
        self.isDirectory = isDirectory
        self.isVideo = isVideo
        self.size = size
        self.relativePath = relativePath
        self.parentID = parentID
        self.fileToken = fileToken
        self.driveID = driveID
    }
}

public struct CloudDriveShareListing: Equatable, Sendable {
    public let provider: CloudDriveProviderKind
    public let shareID: String
    public let title: String
    public let files: [CloudDriveShareFile]
    public let skippedDirectoryCount: Int

    public init(
        provider: CloudDriveProviderKind,
        shareID: String,
        title: String,
        files: [CloudDriveShareFile],
        skippedDirectoryCount: Int = 0
    ) {
        self.provider = provider
        self.shareID = shareID
        self.title = title
        self.files = files
        self.skippedDirectoryCount = skippedDirectoryCount
    }
}

public struct CloudDrivePlaybackInfo: Equatable, Sendable, CustomStringConvertible {
    public let provider: CloudDriveProviderKind
    public let url: URL
    public let format: String
    public let qualityLabel: String
    public let resolution: String?
    public let width: Int?
    public let height: Int?
    public let duration: Double?
    public let size: Int64?
    public let codec: String?
    public let right: String?
    public let transcodingStatus: String?

    public var description: String {
        "CloudDrivePlaybackInfo(provider: \(provider.rawValue), format: \(format), quality: \(qualityLabel), url: redacted)"
    }

    public init(
        provider: CloudDriveProviderKind,
        url: URL,
        format: String,
        qualityLabel: String,
        resolution: String? = nil,
        width: Int? = nil,
        height: Int? = nil,
        duration: Double? = nil,
        size: Int64? = nil,
        codec: String? = nil,
        right: String? = nil,
        transcodingStatus: String? = nil
    ) {
        self.provider = provider
        self.url = url
        self.format = format
        self.qualityLabel = qualityLabel
        self.resolution = resolution
        self.width = width
        self.height = height
        self.duration = duration
        self.size = size
        self.codec = codec
        self.right = right
        self.transcodingStatus = transcodingStatus
    }
}

public struct CloudDrivePlaybackOptions: Equatable, Sendable {
    /// Optional signed-in session cookie for providers whose public preview
    /// accepts one. Public-share playback works with `nil`.
    public let cookie: String?

    public init(cookie: String? = nil) {
        self.cookie = cookie
    }
}

/// Shared contract implemented by Quark, Aliyun and UC clients. Wogg detail
/// parsing, episode construction and playback resolution only talk to this
/// interface, so provider-specific protocol details stay inside each client.
public protocol CloudDriveShareProvider: Sendable {
    var providerKind: CloudDriveProviderKind { get }

    /// Resolve a public share into a flat, video-only episode listing.
    func loadShareListing(shareID: String, passcode: String) async throws -> CloudDriveShareListing

    /// Resolve a playable address for one file from the listing. Implementations
    /// must never save, delete or modify anything in the user's own drive.
    func playbackInfo(
        for file: CloudDriveShareFile,
        shareID: String,
        passcode: String,
        options: CloudDrivePlaybackOptions
    ) async throws -> CloudDrivePlaybackInfo
}

public enum CloudDriveQualityLabel {
    public static func make(
        resolution: String?,
        width: Int?,
        height: Int?,
        codec: String?,
        format: String,
        url: URL? = nil
    ) -> String {
        var parts: [String] = []
        if let resolution, !resolution.isEmpty {
            parts.append(prettyResolution(resolution))
        }
        if let width, let height, width > 0, height > 0 {
            parts.append("\(width)×\(height)")
        }
        if let codec, !codec.isEmpty { parts.append(codec.uppercased()) }
        let lower = format.lowercased()
        let ext = url?.pathExtension.lowercased() ?? ""
        if lower.contains("m3u8") || ext == "m3u8" {
            parts.append("HLS")
        } else if lower.contains("mp4") || ext == "mp4" {
            parts.append("MP4")
        }
        return parts.joined(separator: " · ")
    }

    static func prettyResolution(_ raw: String) -> String {
        let lower = raw.lowercased()
        switch lower {
        case "4k", "2160p": return "4K"
        case "2k", "1440p": return "2K"
        case "super", "high", "1080p": return raw.lowercased() == "super" ? "Super" : raw.uppercased()
        case "normal", "720p": return raw.lowercased() == "normal" ? "Normal" : raw.uppercased()
        case "low", "480p": return raw.uppercased()
        default: return raw
        }
    }
}

public enum CloudDriveVideoExtensions {
    public static let supported: Set<String> = [
        "mp4", "mkv", "mov", "m4v", "avi", "flv", "ts", "m2ts", "webm", "wmv", "rmvb", "rm", "mpg", "mpeg", "3gp"
    ]

    public static func isVideo(fileName: String, formatType: String, category: Int?) -> Bool {
        if (category ?? 0) == 1 { return true }
        if formatType.lowercased().hasPrefix("video/") { return true }
        let ext = (fileName as NSString).pathExtension.lowercased()
        return supported.contains(ext)
    }
}
