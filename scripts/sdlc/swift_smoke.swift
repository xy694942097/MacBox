import Foundation

/// Harness-owned lightweight real smoke for the Swift reference target.
///
/// It compiles with the real MacBoxCore sources (no mocks) and runs the real
/// `DefaultSources.json` bootstrap path: decode -> multi-repo/ TVBox parse ->
/// site compatibility classification -> CMS URL construction.
///
/// It deliberately does not launch the GUI app, touch Keychain, or hit the
/// network; those belong to explicit heavy checks (UI tests / real-source matrix).

enum SmokeError: Error, CustomStringConvertible {
    case usage(String)
    case config(String)
    case noSupported(String)

    var description: String {
        switch self {
        case .usage(let message): return message
        case .config(let message): return message
        case .noSupported(let message): return message
        }
    }
}

@main
struct MacBoxSwiftSmoke {
    static func main() {
        do {
            try run()
        } catch {
            fputs("SWIFT_SMOKE_FAILED: \(error)\n", stderr)
            exit(1)
        }
    }

    static func run() throws {
        let arguments = CommandLine.arguments
        guard arguments.count >= 2 else {
            throw SmokeError.usage("usage: macbox-swift-smoke <DefaultSources.json>")
        }
        let configURL = URL(fileURLWithPath: arguments[1])
        let data: Data
        do {
            data = try Data(contentsOf: configURL)
        } catch {
            throw SmokeError.config("cannot read \(configURL.path): \(error)")
        }
        let text = try TVBoxConfigParser.decodeText(from: data)
        let document = try MultiRepoConfigParser.parse(jsonString: text, baseURL: configURL)
        let config: TVBoxConfig
        switch document {
        case .config(let parsed):
            config = parsed
        case .directory:
            throw SmokeError.config("default sources parsed as a multi-repo directory, expected sites config")
        }
        guard !config.sites.isEmpty else {
            throw SmokeError.config("default sources contain no sites")
        }
        let supported = config.supportedSites
        guard !supported.isEmpty else {
            throw SmokeError.noSupported("default sources contain no protocol-compatible sites")
        }

        var siteSummaries: [[String: Any]] = []
        for site in supported {
            guard let baseURL = site.compatibility.baseURL,
                  let scheme = baseURL.scheme?.lowercased(),
                  scheme == "http" || scheme == "https",
                  baseURL.host?.isEmpty == false else {
                throw SmokeError.config("supported site \(site.key) has no http(s) base URL")
            }
            var summary: [String: Any] = [
                "key": site.key,
                "name": site.name,
                "api": site.api,
                "compatibility": site.compatibility.badgeText,
            ]
            if case .appleCMSJSON(let cmsBase) = site.compatibility {
                let categoriesURL = try CMSRequestBuilder.categoriesURL(baseURL: cmsBase)
                summary["categoriesURL"] = categoriesURL.absoluteString
            }
            siteSummaries.append(summary)
        }

        let summary: [String: Any] = [
            "smoke": "swift-core-default-sources",
            "config": configURL.path,
            "name": config.name ?? "",
            "siteCount": config.sites.count,
            "supportedCount": supported.count,
            "unsupportedCount": config.unsupportedSites.count,
            "sites": siteSummaries,
        ]
        let encoded = try JSONSerialization.data(withJSONObject: summary, options: [.sortedKeys, .prettyPrinted])
        guard let output = String(data: encoded, encoding: .utf8) else {
            throw SmokeError.config("failed to encode smoke summary")
        }
        print(output)
    }
}
