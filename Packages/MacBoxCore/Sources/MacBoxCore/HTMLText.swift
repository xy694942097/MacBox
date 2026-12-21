import Foundation

/// Small HTML-to-text helper for Apple CMS fields that often contain HTML
/// markup (search highlighting, `<br>` line breaks, entities, CDATA).
enum HTMLText {
    static func plain(_ raw: String, preservingLineBreaks: Bool = false) -> String {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return "" }
        if text.hasPrefix("<![CDATA[") && text.hasSuffix("]]>") {
            text = String(text.dropFirst(9).dropLast(3))
        }
        if preservingLineBreaks {
            text = text.replacingOccurrences(of: "(?i)</p\\s*>\\s*<br\\s*/?>", with: "\n", options: .regularExpression)
            text = text.replacingOccurrences(of: "(?i)</p\\s*>\\s*<p[^>]*>", with: "\n", options: .regularExpression)
            text = text.replacingOccurrences(of: "(?i)<br\\s*/?>", with: "\n", options: .regularExpression)
            text = text.replacingOccurrences(of: "(?i)</p\\s*>", with: "\n", options: .regularExpression)
            text = text.replacingOccurrences(of: "(?i)<p[^>]*>", with: "", options: .regularExpression)
        } else {
            text = text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        }
        text = text.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
        text = decodeEntities(text)
        if preservingLineBreaks {
            text = text.replacingOccurrences(of: "[ \\t]+\\n", with: "\n", options: .regularExpression)
            text = text.replacingOccurrences(of: "\\n{3,}", with: "\n\n", options: .regularExpression)
        } else {
            text = text.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func decodeEntities(_ input: String) -> String {
        var text = input
        let named: [(String, String)] = [
            ("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"),
            ("&quot;", "\""), ("&#39;", "'"), ("&apos;", "'"), ("&hellip;", "…"),
            ("&mdash;", "—"), ("&ndash;", "–"), ("&ldquo;", "“"), ("&rdquo;", "”")
        ]
        for (entity, replacement) in named {
            text = text.replacingOccurrences(of: entity, with: replacement, options: .caseInsensitive)
        }
        // Numeric entities: &#123; and &#x1F600;
        guard text.contains("&#") else { return text }
        let pattern = "&#(x?[0-9a-fA-F]+);"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        let nsText = text as NSString
        let matches = regex.matches(in: text, range: NSRange(location: 0, length: nsText.length))
        for match in matches.reversed() {
            guard match.numberOfRanges == 2 else { continue }
            let raw = nsText.substring(with: match.range(at: 1))
            let scalarValue: UInt32?
            if raw.lowercased().hasPrefix("x") {
                scalarValue = UInt32(raw.dropFirst(), radix: 16)
            } else {
                scalarValue = UInt32(raw, radix: 10)
            }
            if let scalarValue, let scalar = UnicodeScalar(scalarValue) {
                let replacement = String(Character(scalar))
                let fullRange = match.range
                text = (text as NSString).replacingCharacters(in: fullRange, with: replacement)
            }
        }
        return text
    }
}
